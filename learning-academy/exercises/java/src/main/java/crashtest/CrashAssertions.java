package crashtest;

/**
 * Exercise ex.consumer-crash-test, part 2: the assertions of a crash test.
 *
 * verifyExactlyOnceEffect(report, messages) must throw AssertionError (with a helpful message) when:
 *  - the scenario did NOT crash (a crash test that never crashed proves nothing);
 *  - the committed offset is not {@code messages} (the consumer did not catch up);
 *  - any message's effect count is not exactly 1 (0 = LOST, 2+ = DUPLICATED EFFECT).
 * Otherwise it returns normally.
 */
public final class CrashAssertions {

    private CrashAssertions() {
    }

    public static void verifyExactlyOnceEffect(CrashScenario.Report report, int messages) {
        // TODO: implement the three checks; name the offending message id in the AssertionError message.
        throw new UnsupportedOperationException("TODO: implement verifyExactlyOnceEffect");
    }
}
