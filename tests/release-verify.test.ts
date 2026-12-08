// Contract tests for the release driver's `git tag -v` predicate
// (scripts/release/verify.mjs). Pure: the spawn result's exit status plus its
// captured output go in, a ship/don't-ship verdict comes out. Hermetic
// fixtures — the strings are the real verifier wordings, so the test pins the
// contract the 0.4.0 cut broke (an ssh-keygen ED25519 tag on this Mac).
import assert from "node:assert/strict";
import { test } from "node:test";
import { parseTagVerification } from "../scripts/release/verify.mjs";

// The exact line this Mac's ssh-keygen prints for the repo's ED25519 signing
// key — the line that aborted the 0.4.0 cut after its finalize commit and tag
// were already written.
const SSH_GOOD =
  'Good "git" signature for * with ED25519 key SHA256:Ahcn5J0IE5rrfKPWcT8uC8rsEsesBt9JdIOyPyaEcK0';

// The older gpg and RSA wordings the predicate accepted before the fix; both
// must keep working, or a different signing backend starts aborting real cuts.
const GPG_GOOD = 'gpg: Good "gpg" signature from "Cristos L-C <cristos@cristoslc.com>"';
const RSA_GOOD = 'Good "rsa" signature for * with RSA key SHA256:abcdef0123456789';

const TAIL = [
  "object 3a25b20a9520a8a72e21e188fb24c34cad5f68a8",
  "type commit",
  "tag v0.4.0",
  'tagger Cristos L-C <cristos@cristoslc.com> 1796751230 -0500',
  "",
  "Release 0.4.0: Every dot board now has an idle-visibility slider keyed to named duration bounds",
  "",
].join("\n");

const good = (output: string) => ({ status: 0, stdout: output, stderr: "" });

test("accepts the exact ssh-keygen ED25519 line this Mac prints", () => {
  const result = parseTagVerification(good(`${SSH_GOOD}\n${TAIL}`));
  assert.equal(result.ok, true);
  assert.equal(result.goodLine, SSH_GOOD);
});

test("keeps accepting the gpg wording", () => {
  assert.equal(parseTagVerification(good(`${GPG_GOOD}\n${TAIL}`)).ok, true);
});

test("keeps accepting the rsa wording", () => {
  assert.equal(parseTagVerification(good(`${RSA_GOOD}\n${TAIL}`)).ok, true);
});

test("rejects a BAD signature even when the exit status is zero", () => {
  const result = parseTagVerification({
    status: 0,
    stdout: "",
    stderr: "gpg: BAD signature from \"Cristos L-C <cristos@cristoslc.com>\"\n",
  });
  assert.equal(result.ok, false);
  assert.equal(result.goodLine, null);
});

test("rejects a non-zero exit even when a Good line printed", () => {
  // The allowlist miss: ssh-keygen prints the Good line, git then reports
  // "No principal matched." and exits non-zero. The Good text alone is not
  // enough — the signer must also match gpg.ssh.allowedSignersFile.
  const result = parseTagVerification({
    status: 1,
    stdout: `${SSH_GOOD}\nNo principal matched.\n${TAIL}`,
    stderr: "",
  });
  assert.equal(result.ok, false);
});

test("rejects a non-zero exit with no Good line at all", () => {
  const result = parseTagVerification({
    status: 128,
    stdout: "",
    stderr: "fatal: not a valid tag object\n",
  });
  assert.equal(result.ok, false);
  assert.equal(result.goodLine, null);
});

test("rejects a zero exit with no Good line (a successful spawn is not a verdict)", () => {
  const result = parseTagVerification(good(TAIL));
  assert.equal(result.ok, false);
});

test("finds the Good line on stderr as well as stdout", () => {
  const result = parseTagVerification({
    status: 0,
    stdout: TAIL,
    stderr: `${SSH_GOOD}\n`,
  });
  assert.equal(result.ok, true);
  assert.equal(result.goodLine, SSH_GOOD);
});

test("refuses a result with no numeric exit status", () => {
  assert.throws(() => parseTagVerification({ stdout: SSH_GOOD }), /exit status/);
  assert.throws(() => parseTagVerification({ status: "0", stdout: SSH_GOOD }), /exit status/);
  assert.throws(() => parseTagVerification(undefined as never), /exit status/);
});
