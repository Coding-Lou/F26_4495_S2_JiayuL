package idempotent;

public enum ProcessResult {
    /** This delivery created the registration and took the seat. */
    CONFIRMED,
    /** The participant already has an active registration: a redelivery. Nothing changed. */
    ALREADY_ACTIVE,
    /** No database seat was left; the admission was compensated (released). */
    FULL
}
