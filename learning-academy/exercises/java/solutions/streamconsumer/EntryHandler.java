package streamconsumer;

import java.util.Map;

/** Business processing of one stream entry. Throwing means "not processed": do not acknowledge. */
@FunctionalInterface
public interface EntryHandler {
    void handle(String entryId, Map<String, String> fields);
}
