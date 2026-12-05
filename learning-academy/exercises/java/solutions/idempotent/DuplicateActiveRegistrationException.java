package idempotent;

/** What the simulated unique index throws when a second active registration is inserted. */
public final class DuplicateActiveRegistrationException extends RuntimeException {
    public DuplicateActiveRegistrationException(String participant) {
        super("active registration already exists for " + participant);
    }
}
