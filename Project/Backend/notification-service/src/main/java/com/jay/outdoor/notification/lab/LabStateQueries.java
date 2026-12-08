package com.jay.outdoor.notification.lab;

import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

import java.util.LinkedHashMap;
import java.util.Map;
import java.util.UUID;

/** Independent table counts for the lab state endpoint: they never share a source with the Kafka counters. */
@Component
@ConditionalOnProperty(prefix = "notification.perf-lab", name = "enabled", havingValue = "true")
public class LabStateQueries {

    private final JdbcTemplate jdbc;
    private final UnsafeLabRepository unsafe;

    public LabStateQueries(JdbcTemplate jdbc, UnsafeLabRepository unsafe) {
        this.jdbc = jdbc;
        this.unsafe = unsafe;
    }

    public Map<String, Long> counts() {
        Map<String, Long> counts = new LinkedHashMap<>();
        counts.put("inboxRows", count("inbox_events"));
        counts.put("projectionRows", count("registration_projection"));
        counts.put("confirmedProjectionRows",
                jdbc.queryForObject("SELECT count(*) FROM registration_projection WHERE status = 'CONFIRMED'", Long.class));
        counts.put("notificationIntents", count("notification_intents"));
        counts.put("unsafeLabIntents", unsafe.count());
        return counts;
    }

    /** Participation statistics of one group event, read from the {@code group_event_participation} view. */
    public Map<String, Object> participation(UUID groupEventId) {
        return jdbc.query("SELECT confirmed_count, cancelled_count, registration_count FROM group_event_participation "
                        + "WHERE group_event_id = ?",
                rs -> {
                    Map<String, Object> row = new LinkedHashMap<>();
                    row.put("groupEventId", groupEventId.toString());
                    if (rs.next()) {
                        row.put("confirmed", rs.getLong("confirmed_count"));
                        row.put("cancelled", rs.getLong("cancelled_count"));
                        row.put("registrations", rs.getLong("registration_count"));
                    } else {
                        row.put("confirmed", 0L);
                        row.put("cancelled", 0L);
                        row.put("registrations", 0L);
                    }
                    return row;
                }, groupEventId);
    }

    /** Empties the business tables (lab hygiene between experiments). Never touches Flyway history. */
    public void reset() {
        jdbc.execute("TRUNCATE TABLE inbox_events, registration_projection, notification_intents");
        unsafe.truncate();
    }

    private long count(String table) {
        Long rows = jdbc.queryForObject("SELECT count(*) FROM " + table, Long.class);
        return rows == null ? 0 : rows;
    }
}
