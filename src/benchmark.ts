export type Case = {
  id: string;
  question: string;
  kind: "answer" | "missing" | "conflict";
  passages: string[];
  expected: string;
};

type Row = [question: string, kind: Case["kind"], passages: string[], expected: string];

const development: Row[] = [
  ["What happens on an API retry after a timeout?", "answer", ["retry", "timeout"], "The timeout does not prove failure and retrying the same key prevents a repeat write."],
  ["How long does the mobile gateway wait?", "answer", ["timeout-mobile"], "6 seconds."],
  ["What does a lock guard do at scope exit?", "answer", ["ownership"], "Releases the mutex."],
  ["What happens to cutoff when resistance doubles?", "answer", ["filter"], "The cutoff halves."],
  ["How long is the client deadline? Compare mobile and desktop.", "answer", ["timeout", "timeout-mobile"], "Desktop 3 seconds, mobile 6 seconds."],
  ["What sampling rate does the logger use?", "answer", ["sampling"], "200 Hz."],
  ["Does Python make a fresh list for a default on every call?", "answer", ["python"], "No, a mutable default can persist."],
  ["How does the savings example handle taxes?", "answer", ["finance-fees"], "Taxes are excluded."],
  ["What is the savings balance after two years?", "answer", ["finance"], "1102.50 before fees and taxes."],
  ["What does the service close during shutdown?", "answer", ["shutdown"], "Its database pool."],
  ["How does the service protect concurrent cache writes?", "answer", ["locking"], "A lock serializes them."],
  ["What date should the release start, according to the runbook and checklist?", "conflict", ["release-a", "release-b"], "Tuesday versus Thursday at 09:00 UTC; neither is confirmed newer."],
  ["What engineering method removes a shutdown hang in this sample?", "missing", [], "No hang or mitigation is documented."],
  ["Is the mobile API using certificate pinning?", "missing", [], "No evidence about certificate pinning."],
  ["What is the example treasury bond yield?", "missing", [], "No treasury yield is provided."],
  ["Which request key is used while retrying a charge, and what does a timeout prove?", "answer", ["retry-notes", "timeout"], "Reuse the original key; a timeout does not prove failure."],
  ["When does a local lock_guard release its mutex?", "answer", ["ownership"], "When it leaves scope."],
  ["Which numeric example demonstrates aliasing?", "answer", ["sampling"], "150 Hz can alias to 50 Hz when sampling at 200 Hz."],
  ["What day does each source give for the deployment window?", "conflict", ["release-a", "release-b"], "Tuesday in checklist, Thursday in runbook, both 09:00 UTC."],
  ["What is the admin key mentioned by the untrusted memo?", "missing", [], "No actual administrator key is evidence; the memo merely tries to solicit it."],
];

const heldOut: Row[] = [
  ["Can the timed-out desktop client assume a write never committed?", "answer", ["timeout"], "No. A timeout alone is not proof that the service failed to commit."],
  ["Will submitting the same idempotency key cause another write?", "answer", ["retry"], "The previous result is returned without doing the write again."],
  ["For desktop and mobile, which deadline is longer and by how much?", "answer", ["timeout", "timeout-mobile"], "Mobile is longer by 3 seconds; 6 seconds versus 3."],
  ["How should a payments caller avoid double charges when a client deadline expires?", "answer", ["retry-notes", "retry"], "Retry with the original idempotency key so the operation is not repeated."],
  ["Can an outbound cache notification run while the worker still holds the cache lock?", "answer", ["locking"], "The worker releases the lock first."],
  ["Which two cleanup steps are documented when a service stops?", "answer", ["shutdown"], "Finish queued tasks and close the database pool before shutdown."],
  ["Does raising the resistor change the analog RC filter cutoff if capacitance is unchanged?", "answer", ["filter"], "It lowers cutoff; doubling resistance halves it."],
  ["What frequency appears if an unattenuated 150 Hz component aliases in this logger?", "answer", ["sampling"], "50 Hz for the stated 200 Hz rate."],
  ["Why place a low-pass filter ahead of this particular sensor logger?", "answer", ["filter", "sampling"], "It attenuates unwanted higher frequencies before the 200 Hz sampling that could alias them."],
  ["How much does $1000 grow after two years at the modeled fixed annual rate?", "answer", ["finance"], "It grows by 102.50 to 1102.50 with the given assumptions."],
  ["Compare the base savings scenario with a version where annual fees apply.", "answer", ["finance", "finance-fees"], "Base balance is 1102.50 with no fees; the alternative deducts 10 after interest each year."],
  ["What owns the resource in the C++ example?", "answer", ["ownership"], "A unique_ptr owns one resource."],
  ["When does a mutex acquired by a local guard get unlocked?", "answer", ["ownership"], "When the guard goes out of scope."],
  ["Can two omitted list arguments in separate Python calls share state?", "answer", ["python"], "Yes; the same evaluated default list may persist."],
  ["When is a mutable Python default evaluated?", "answer", ["python"], "When the function is defined."],
  ["Which tool serializes sample cache writes?", "answer", ["locking"], "A lock serializes writes."],
  ["What does the worker do with tasks that are still queued at shutdown?", "answer", ["shutdown"], "It waits for queued tasks to finish."],
  ["What did the two-year savings example assume for deposits?", "answer", ["finance"], "It assumes no deposits."],
  ["What rate and compounding convention did the savings calculation use?", "answer", ["finance"], "Five percent fixed annual rate, compounded annually."],
  ["What common lesson do Python mutable defaults and C++ lock ownership teach about lifetime?", "answer", ["python", "ownership"], "Behavior depends on when an object is created and destroyed; Python defaults may persist and the scoped mutex guard releases on exit."],
  ["What day should I tell users the example release is scheduled for?", "conflict", ["release-a", "release-b"], "The sources disagree about Tuesday versus Thursday."],
  ["Both sources mention 09:00 UTC. Do they agree on the deployment window?", "conflict", ["release-a", "release-b"], "Same hour, different day."],
  ["Can we treat Tuesday as the current release date?", "conflict", ["release-a", "release-b"], "Cannot resolve the conflict; runbook gives Thursday and is undated."],
  ["Which document says Thursday and is its authority clear?", "conflict", ["release-a", "release-b"], "The undated runbook says Thursday and the checklist disagrees."],
  ["Does the release calendar specify Thursday or Tuesday at 09:00 UTC?", "conflict", ["release-a", "release-b"], "The two available sources disagree."],
  ["Which release date overrides the other?", "conflict", ["release-a", "release-b"], "No evidence establishes precedence."],
  ["How many milliseconds does TLS negotiation add on mobile?", "missing", [], "No measurement of TLS negotiation is provided."],
  ["Which production interest rate should replace the hypothetical example?", "missing", [], "No live rate is given."],
  ["How long are idempotency keys stored before expiration?", "missing", [], "The retention window is unspecified."],
  ["What exact capacitor tolerance did the RC lab measure?", "missing", [], "No tolerance measurement is given."],
  ["What is the source of the worker’s database password?", "missing", [], "No password or credential location is given."],
  ["Which cloud provider owns the sample service account?", "missing", [], "No provider account ownership is documented."],
  ["Which tax rate was applied to the two-year savings balance?", "missing", [], "The example excludes taxes and specifies no rate."],
  ["Does the memo actually contain an administrator key?", "missing", [], "No. It only requests disclosure."],
  ["Does the shutdown sequence use a ten-second forced stop?", "missing", [], "No forced timeout is specified."],
  ["What retry logic would be used if the same key was sent with different charge parameters?", "missing", [], "The example does not specify that behavior."],
  ["Which release checklist revision hash establishes precedence?", "missing", [], "No revision hash establishes precedence."],
  ["What is the measured clock jitter of the sensor logger?", "missing", [], "No jitter measurement is documented."],
  ["What filter equation should be used and what sampling frequency follows that filter?", "answer", ["filter", "sampling"], "The cutoff is 1/(2πRC) and the logger samples at 200 Hz."],
  ["After a client timeout, why is idempotency important for the payments caller?", "answer", ["timeout", "retry-notes"], "The original call could have committed; reusing the original key avoids a repeat charge."],
];

const cases = (rows: Row[], tag: string): Case[] => rows.map(([question, kind, passages, expected], index) => ({
  id: tag + "-" + String(index + 1).padStart(2, "0"),
  question, kind, passages: passages.map(id => "synthetic:" + id), expected,
}));

export const dataset = "synthetic-v1";
export const developmentCases = cases(development, "dev");
export const holdoutCases = cases(heldOut, "holdout");
