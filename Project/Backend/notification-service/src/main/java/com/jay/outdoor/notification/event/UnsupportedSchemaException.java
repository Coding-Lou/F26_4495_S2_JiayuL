package com.jay.outdoor.notification.event;

/**
 * The envelope carries a {@code schemaVersion} this consumer does not understand. Never retried
 * (retrying cannot make the schema known): the record goes to the dead-letter topic and is kept for
 * replay after a deployment that supports the version.
 */
public class UnsupportedSchemaException extends RuntimeException {

    private final int schemaVersion;

    public UnsupportedSchemaException(int schemaVersion) {
        super("Unsupported schemaVersion " + schemaVersion);
        this.schemaVersion = schemaVersion;
    }

    public int schemaVersion() {
        return schemaVersion;
    }
}
