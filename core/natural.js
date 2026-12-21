// Flight numbers in number order: QFA2 comes before QFA10 (plain text order would put QFA10 first).
const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });
export const byFlight = (a, b) => collator.compare(a.flight, b.flight);
