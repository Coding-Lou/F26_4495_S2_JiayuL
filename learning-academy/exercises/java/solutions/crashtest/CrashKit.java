package crashtest;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/**
 * GIVEN: a tiny in-memory model of "log + consumer + database" with fault injection, so the crash test can
 * run without Docker. DurableLog and DurableStore survive a "restart" (you reuse the same instances);
 * a Consumer instance does not (you create a new one, like a new process).
 */
public final class CrashKit {

    private CrashKit() {
    }

    /** Where, inside the processing of one message, the process dies. */
    public enum CrashPoint { NONE, BEFORE_FIRST_WRITE, BETWEEN_WRITES, AFTER_SECOND_WRITE }

    /** How the consumer under test is written. Only SAFE is correct. */
    public enum Mode {
        /** effect (idempotent, by message id) then commit offset. */
        SAFE,
        /** BUG: commits the offset before applying the effect. */
        COMMIT_FIRST,
        /** BUG: effect then commit, but the effect is not deduplicated. */
        NO_DEDUP
    }

    /** Like kill -9: an Error, so ordinary catch (RuntimeException) blocks do not swallow it. */
    public static final class SimulatedCrash extends Error {
        public SimulatedCrash(String where) {
            super("simulated crash " + where);
        }
    }

    /** Fires once, at the armed point and message index. */
    public static final class FaultInjector {
        private final CrashPoint point;
        private final int atIndex;
        private boolean fired;

        public FaultInjector(CrashPoint point, int atIndex) {
            this.point = point;
            this.atIndex = atIndex;
        }

        public static FaultInjector none() {
            return new FaultInjector(CrashPoint.NONE, -1);
        }

        void at(CrashPoint here, int index) {
            if (!fired && point == here && index == atIndex) {
                fired = true;
                throw new SimulatedCrash(here + " of message " + index);
            }
        }

        public boolean fired() {
            return fired;
        }
    }

    /** The broker log plus the group's committed offset (the next offset to read). */
    public static final class DurableLog {
        private final List<String> messageIds = new ArrayList<>();
        private int committed;

        public DurableLog(int messages) {
            for (int i = 0; i < messages; i++) messageIds.add("msg-" + i);
        }

        public int size() {
            return messageIds.size();
        }

        String idAt(int offset) {
            return messageIds.get(offset);
        }

        public String messageId(int offset) {
            return idAt(offset);
        }

        void commit(int nextOffset) {
            committed = nextOffset;
        }

        public int committed() {
            return committed;
        }
    }

    /** The database: effects per message id, plus an idempotency record (an inbox). */
    public static final class DurableStore {
        private final Map<String, Integer> effects = new HashMap<>();
        private int duplicatesSeen;

        /** Effect + inbox row in one atomic step: a repeat of the same id is a no-op. */
        void applyIdempotent(String id) {
            if (effects.containsKey(id)) {
                duplicatesSeen++;
                return;
            }
            effects.put(id, 1);
        }

        /** The bug: no inbox check. */
        void applyBlindly(String id) {
            effects.merge(id, 1, Integer::sum);
        }

        public int effectCount(String id) {
            return effects.getOrDefault(id, 0);
        }

        public int duplicatesSeen() {
            return duplicatesSeen;
        }
    }

    /** One consumer process. runUntilCaughtUp() reads from the committed offset to the end of the log. */
    public static final class Consumer {
        private final DurableLog log;
        private final DurableStore store;
        private final FaultInjector faults;
        private final Mode mode;

        public Consumer(DurableLog log, DurableStore store, FaultInjector faults, Mode mode) {
            this.log = log;
            this.store = store;
            this.faults = faults;
            this.mode = mode;
        }

        public void runUntilCaughtUp() {
            for (int i = log.committed(); i < log.size(); i++) {
                String id = log.idAt(i);
                faults.at(CrashPoint.BEFORE_FIRST_WRITE, i);
                if (mode == Mode.COMMIT_FIRST) {
                    log.commit(i + 1);
                    faults.at(CrashPoint.BETWEEN_WRITES, i);
                    store.applyIdempotent(id);
                } else {
                    if (mode == Mode.SAFE) store.applyIdempotent(id);
                    else store.applyBlindly(id);
                    faults.at(CrashPoint.BETWEEN_WRITES, i);
                    log.commit(i + 1);
                }
                faults.at(CrashPoint.AFTER_SECOND_WRITE, i);
            }
        }
    }
}
