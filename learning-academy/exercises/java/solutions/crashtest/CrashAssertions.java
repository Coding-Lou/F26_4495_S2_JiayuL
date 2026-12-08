package crashtest;

import java.util.Map;

/** Reference solution for ex.consumer-crash-test, part 2 (simplified teaching code). */
public final class CrashAssertions {

    private CrashAssertions() {
    }

    public static void verifyExactlyOnceEffect(CrashScenario.Report report, int messages) {
        if (!report.crashed()) {
            throw new AssertionError("the fault never fired: this run proves nothing about crashes");
        }
        if (report.committedOffset() != messages) {
            throw new AssertionError("consumer did not catch up: committed " + report.committedOffset() + " of " + messages);
        }
        if (report.effectsPerMessage().size() != messages) {
            throw new AssertionError("expected " + messages + " messages in the report, got " + report.effectsPerMessage().size());
        }
        for (Map.Entry<String, Integer> e : report.effectsPerMessage().entrySet()) {
            int n = e.getValue();
            if (n == 0) throw new AssertionError(e.getKey() + " was LOST (0 effects)");
            if (n > 1) throw new AssertionError(e.getKey() + " was applied " + n + " times (duplicate effect)");
        }
    }
}
