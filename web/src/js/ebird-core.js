// Matching eBird's reports to the field guide. Pure, so it runs under `node --test`.

/**
 * eBird's reports under the field guide's species codes and names.
 *
 * Many field-guide codes aren't eBird's, and a few are eBird's code for a
 * different bird, so a report's code is only ever looked up in `ebirdToCode`
 * (eBird code -> field-guide code). Birds outside the field guide get a code of
 * their own ("ebird-<code>").
 */
export function toGuideReports(reports, ebirdToCode, lookup = () => null) {
  return (reports ?? []).map((report) => {
    const code = ebirdToCode.get(report.speciesCode);
    const species = code ? lookup(code) : null;
    if (!species) return { ...report, speciesCode: `ebird-${report.speciesCode}` };
    return { ...report, speciesCode: code, comName: species.commonName, sciName: species.scientificName };
  });
}
