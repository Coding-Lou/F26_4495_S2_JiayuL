package crashtest;

import crashtest.CrashKit.CrashPoint;
import crashtest.CrashKit.Mode;

import java.util.Map;

/**
 * Exercise ex.consumer-crash-test, part 1: drive a crash and a restart.
 *
 * run(mode, point, crashAtIndex, messages):
 *  1. Build ONE DurableLog(messages) and ONE DurableStore (they survive the restart).
 *  2. First process: new Consumer(log, store, new FaultInjector(point, crashAtIndex), mode).runUntilCaughtUp();
 *     catch CrashKit.SimulatedCrash (and only that) and remember that it crashed.
 *  3. Restart: a NEW Consumer with FaultInjector.none() on the same log and store, runUntilCaughtUp().
 *  4. Return a Report: crashed?, committed offset, effect count per message id, duplicatesSeen.
 */
public final class CrashScenario {

    private CrashScenario() {
    }

    public record Report(boolean crashed, int committedOffset, Map<String, Integer> effectsPerMessage, int duplicatesSeen) {
    }

    public static Report run(Mode mode, CrashPoint point, int crashAtIndex, int messages) {
        // TODO: steps 1-4. Use log.messageId(i) and store.effectCount(id) to build effectsPerMessage.
        throw new UnsupportedOperationException("TODO: implement run");
    }
}
