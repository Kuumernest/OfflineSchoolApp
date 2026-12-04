// app/admin/exams/term-results.js
//
// Term results: compute, read, publish / unpublish and print the term report
// cards — the phone's counterpart of the web's /exams/term-results. The
// screen is shared with annual results (src/components/results/
// PeriodResultsScreen.js); online-only.

import PeriodResultsScreen from "../../../src/components/results/PeriodResultsScreen";

export default function TermResultsRoute() {
  return <PeriodResultsScreen layer="term" />;
}
