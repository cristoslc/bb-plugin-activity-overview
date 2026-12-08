/**
 * The `git tag -v` verification predicate for the release driver
 * (scripts/release/run.mjs). Pure: the spawn result (exit status plus the
 * captured output) goes in, a ship/don't-ship verdict comes out.
 * tests/release-verify.test.ts pins the contract.
 *
 * Two conditions, both required:
 *
 *   1. A zero exit status. That is git's own verdict, and it already carries
 *      the allowed-signers match: when the signature is good but the signer
 *      is not listed in `gpg.ssh.allowedSignersFile`, git exits non-zero and
 *      prints "No principal matched." — the Good line prints anyway, so the
 *      status, not the text, is what enforces the allowlist.
 *   2. A Good-signature line in the output. The wording tracks the signing
 *      backend: gpg and RSA signatures print `Good "gpg" signature` /
 *      `Good "rsa" signature`, and this repo's ED25519 ssh signing key makes
 *      ssh-keygen print `Good "git" signature for <principal> with ED25519
 *      key SHA256:…`. The original predicate knew only the first two, so
 *      every real cut aborted after the finalize commit and the tag were
 *      already written — that is what happened to 0.4.0 on 2026-12-08.
 */
const GOOD_SIGNATURE = /Good "(gpg|rsa|git)" signature/;

/**
 * Decide whether a `git tag -v` run may ship.
 *
 * Returns `{ ok, goodLine, text }`: `ok` is the verdict, `goodLine` is the
 * matched line (for the driver's log, null when none matched), and `text` is
 * the combined output for the failure message. A missing or non-numeric exit
 * status throws — a verdict without a status is a bug in the caller, not a
 * failed verification.
 */
export function parseTagVerification(result) {
  if (!result || typeof result.status !== "number") {
    throw new Error(
      "parseTagVerification needs the spawn result's numeric exit status (got " +
        `${JSON.stringify(result?.status)})`,
    );
  }
  const text = `${result.stdout ?? ""}\n${result.stderr ?? ""}`;
  const goodLine =
    text
      .split("\n")
      .map((line) => line.trim())
      .find((line) => GOOD_SIGNATURE.test(line)) ?? null;
  return { ok: result.status === 0 && goodLine !== null, goodLine, text };
}
