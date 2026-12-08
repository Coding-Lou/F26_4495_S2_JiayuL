package idempotent;

/**
 * Exercise ex.idempotent-processing.
 *
 * Make process() safe to call any number of times, concurrently, for the same WorkItem:
 *  - first delivery: insert the active registration AND take one seat, in ONE transaction -> CONFIRMED;
 *  - any redelivery: ALREADY_ACTIVE, with no second seat and NO release of the admission;
 *  - no seat left: nothing persisted, release the admission once -> FULL;
 *  - any other exception (e.g. the database is down): let it propagate, persist nothing, release
 *    nothing (the caller will retry later; compensating now could free a seat that a retry needs).
 */
public final class RegistrationProcessor {

    private final RegistrationStore store;
    private final AdmissionLedger admissions;

    public RegistrationProcessor(RegistrationStore store, AdmissionLedger admissions) {
        this.store = store;
        this.admissions = admissions;
    }

    public ProcessResult process(WorkItem item) {
        // TODO 1: optional fast path: if hasActive(...) return ALREADY_ACTIVE (it is NOT enough on its own).
        // TODO 2: in store.inTransaction(tx -> ...): insertActive + tryReserveSeat; make "no seat" roll back the
        //         insert (throw from inside the transaction).
        // TODO 3: map DuplicateActiveRegistrationException -> ALREADY_ACTIVE (the constraint is the real guard).
        // TODO 4: map "no seat" -> admissions.release(...) then FULL. Never release on ALREADY_ACTIVE.
        throw new UnsupportedOperationException("TODO: implement process");
    }
}
