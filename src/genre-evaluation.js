function normalizeGenre(value) {
  return String(value ?? "").trim().toLocaleLowerCase();
}

export function evaluateGenreCorrections(examples, getGenreFamily) {
  const evaluated = [];
  const byGenre = new Map();
  for (const example of examples ?? []) {
    if (!example?.primary) continue;
    const secondary = String(example.secondary ?? "").trim();
    const label = secondary ? `${example.primary} / ${secondary}` : example.primary;
    const key = `${normalizeGenre(example.primary)}\u0000${normalizeGenre(secondary)}`;
    const entry = byGenre.get(key) ?? { primary: example.primary, secondary, label, total: 0, verified: 0, exact: 0, sameFamily: 0 };
    entry.total += 1;
    byGenre.set(key, entry);
    if (!["corrected", "accepted"].includes(example.kind) || !example.profile || typeof example.profile !== "object") continue;
    const prediction = example.votes?.offline || Object.entries(example.profile)
      .filter(([genre, score]) => genre && Number.isFinite(Number(score)))
      .sort((first, second) => Number(second[1]) - Number(first[1]))[0]?.[0];
    if (!prediction) continue;
    const predictedFamily = getGenreFamily(prediction);
    const targetLabels = [example.primary, secondary].filter(Boolean);
    const targetFamilies = new Set(targetLabels.map(getGenreFamily).filter((family) => family && family !== "Other"));
    const exact = targetLabels.some((label) => normalizeGenre(label) === normalizeGenre(prediction));
    const sameFamily = targetFamilies.has(predictedFamily);
    evaluated.push({
      actual: label,
      predicted: prediction,
      exact,
      sameFamily
    });
    entry.verified += 1;
    if (exact) entry.exact += 1;
    if (sameFamily) entry.sameFamily += 1;
  }

  const exactCount = evaluated.filter((item) => item.exact).length;
  const familyCount = evaluated.filter((item) => item.sameFamily).length;
  return {
    sampleSize: evaluated.length,
    exactCount,
    familyCount,
    exactPercent: evaluated.length ? Math.round((exactCount / evaluated.length) * 100) : null,
    familyPercent: evaluated.length ? Math.round((familyCount / evaluated.length) * 100) : null,
    byGenre: Array.from(byGenre.values()).sort((first, second) => first.label.localeCompare(second.label))
  };
}
