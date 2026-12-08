package idempotent;

/** Reference solution for ex.idempotent-processing (simplified teaching code). */
public final class RegistrationProcessor {

    /** Thrown inside the transaction so the store rolls the insert back. */
    private static final class NoSeatLeft extends RuntimeException {
        NoSeatLeft() {
            super(null, null, false, false);
        }
    }

    private final RegistrationStore store;
    private final AdmissionLedger admissions;

    public RegistrationProcessor(RegistrationStore store, AdmissionLedger admissions) {
        this.store = store;
        this.admissions = admissions;
    }

    public ProcessResult process(WorkItem item) {
        try {
            return store.inTransaction(tx -> {
                if (tx.hasActive(item.participant())) {
                    return ProcessResult.ALREADY_ACTIVE;          // cheap fast path for the common redelivery
                }
                tx.insertActive(item.participant());              // the unique index is the real guard
                if (!tx.tryReserveSeat()) {
                    throw new NoSeatLeft();                       // rolls the insert back
                }
                return ProcessResult.CONFIRMED;
            });
        } catch (DuplicateActiveRegistrationException raceLost) {
            return ProcessResult.ALREADY_ACTIVE;                  // a concurrent delivery won; the seat was rolled back
        } catch (NoSeatLeft full) {
            admissions.release(item.participant());               // the database will never hold this seat
            return ProcessResult.FULL;
        }
        // Any other RuntimeException propagates: nothing persisted, nothing released, the caller retries.
    }
}
