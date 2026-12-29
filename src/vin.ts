// Engine-specific recall applicability checks for decode_vin_recalls (v0.2.2).

export interface EngineProfile {
  cylinders: number | null;
  displacement_l: number | null;
}

export interface RecallApplicability {
  applicable: boolean;
  reason: string | null;
  recall_engine: { cylinders: number[]; displacement_l: number[]; labels: string[] } | null;
}

const WORD_NUM: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, ten: 10, twelve: 12,
};

function num(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
}

export function engineProfileFromVpic(r: any): EngineProfile {
  return {
    cylinders: num(r?.EngineCylinders),
    displacement_l: num(r?.DisplacementL),
  };
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

/** Extract engine restrictions (cylinder counts, V-layouts, displacements) from recall text. */
export function extractRecallEngine(text: string): { cylinders: number[]; displacement_l: number[]; labels: string[] } {
  const cylinders = new Set<number>();
  const displacement = new Set<number>();
  const labels: string[] = [];
  const t = String(text || "");

  for (const m of t.matchAll(/\b(one|two|three|four|five|six|seven|eight|ten|twelve|\d{1,2})\s*-?\s*(?:cylinder|cyl\.?)\b/gi)) {
    const raw = m[1].toLowerCase();
    const n = WORD_NUM[raw] ?? Number(raw);
    if (n >= 1 && n <= 16) {
      cylinders.add(n);
      labels.push(m[0].trim());
    }
  }
  // "V6", "V-8", "V 6" engine layout names
  for (const m of t.matchAll(/\bV-?\s?(\d{1,2})\b(?!\s*(?:\.|,\d))/g)) {
    const n = Number(m[1]);
    if ([4, 6, 8, 10, 12, 16].includes(n)) {
      cylinders.add(n);
      labels.push(m[0].trim());
    }
  }
  for (const m of t.matchAll(/\b(\d\.\d)\s*-?\s*(?:L|liter|litre|liters|litres)\b/gi)) {
    const n = Number(m[1]);
    if (n >= 0.5 && n <= 9) {
      displacement.add(round1(n));
      labels.push(m[0].trim());
    }
  }
  return { cylinders: [...cylinders].sort((a, b) => a - b), displacement_l: [...displacement].sort((a, b) => a - b), labels: [...new Set(labels)] };
}

export function assessRecallApplicability(recall: any, engine: EngineProfile): RecallApplicability {
  const text = [recall?.Component, recall?.Summary, recall?.Notes, recall?.Consequence, recall?.Remedy]
    .filter(Boolean)
    .join(" ");
  const found = extractRecallEngine(text);
  if (found.cylinders.length === 0 && found.displacement_l.length === 0) {
    return { applicable: true, reason: null, recall_engine: null };
  }

  const reasons: string[] = [];
  let cylinderMismatch = false;
  let displacementMismatch = false;

  if (found.cylinders.length && engine.cylinders !== null && !found.cylinders.includes(engine.cylinders)) {
    cylinderMismatch = true;
    reasons.push(
      "Recall text limits this campaign to " + found.cylinders.join(" or ") + "-cylinder engines (" +
        found.labels.filter((l) => /cyl|cylinder|^V/i.test(l)).join(", ") + "), but the VIN decodes to a " +
        engine.cylinders + "-cylinder engine.",
    );
  }

  if (found.displacement_l.length && engine.displacement_l !== null) {
    const veh = engine.displacement_l;
    const close = found.displacement_l.some((d) => Math.abs(d - veh) <= 0.15);
    if (!close) {
      displacementMismatch = true;
      reasons.push(
        "Recall text limits this campaign to " + found.displacement_l.map((d) => d.toFixed(1) + "L").join(" or ") +
          " engines, but the VIN decodes to " + round1(veh).toFixed(1) + "L.",
      );
    }
  }

  // If the recall names a cylinder count that matches, a displacement mention of a different
  // rounding should not override it; require the mismatch to be consistent.
  if (found.cylinders.length && engine.cylinders !== null && found.cylinders.includes(engine.cylinders)) {
    displacementMismatch = false;
  }

  const mismatch = cylinderMismatch || displacementMismatch;
  return {
    applicable: !mismatch,
    reason: mismatch ? reasons.join(" ") : null,
    recall_engine: found,
  };
}
