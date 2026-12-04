// app/admin/exams/annual-results.js
//
// Annual results: compute, read, publish / unpublish and print the annual
// report cards (the only card with a promotion decision) — the phone's
// counterpart of the web's /exams/annual-results. Shared screen:
// src/components/results/PeriodResultsScreen.js; online-only.

import PeriodResultsScreen from "../../../src/components/results/PeriodResultsScreen";

export default function AnnualResultsRoute() {
  return <PeriodResultsScreen layer="annual" />;
}
