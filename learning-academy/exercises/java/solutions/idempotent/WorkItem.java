package idempotent;

/** One delivery of "participant was admitted, please persist the registration". May arrive more than once. */
public record WorkItem(String entryId, String participant) {
}
