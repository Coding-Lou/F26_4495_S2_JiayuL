package crashtest;

import crashtest.CrashKit.Consumer;
import crashtest.CrashKit.CrashPoint;
import crashtest.CrashKit.DurableLog;
import crashtest.CrashKit.DurableStore;
import crashtest.CrashKit.FaultInjector;
import crashtest.CrashKit.Mode;
import crashtest.CrashKit.SimulatedCrash;

import java.util.LinkedHashMap;
import java.util.Map;

/** Reference solution for ex.consumer-crash-test, part 1 (simplified teaching code). */
public final class CrashScenario {

    private CrashScenario() {
    }

    public record Report(boolean crashed, int committedOffset, Map<String, Integer> effectsPerMessage, int duplicatesSeen) {
    }

    public static Report run(Mode mode, CrashPoint point, int crashAtIndex, int messages) {
        DurableLog log = new DurableLog(messages);
        DurableStore store = new DurableStore();

        boolean crashed = false;
        try {
            new Consumer(log, store, new FaultInjector(point, crashAtIndex), mode).runUntilCaughtUp();
        } catch (SimulatedCrash expected) {
            crashed = true;                                   // the process "died" here
        }

        new Consumer(log, store, FaultInjector.none(), mode).runUntilCaughtUp();   // the restart

        Map<String, Integer> effects = new LinkedHashMap<>();
        for (int i = 0; i < log.size(); i++) {
            String id = log.messageId(i);
            effects.put(id, store.effectCount(id));
        }
        return new Report(crashed, log.committed(), effects, store.duplicatesSeen());
    }
}
