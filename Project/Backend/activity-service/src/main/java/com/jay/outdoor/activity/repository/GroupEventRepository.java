package com.jay.outdoor.activity.repository;

import com.jay.outdoor.activity.entity.GroupEvent;
import com.jay.outdoor.activity.entity.GroupEventStatus;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.transaction.annotation.Transactional;

import java.time.Instant;
import java.util.Collection;
import java.util.UUID;

public interface GroupEventRepository extends JpaRepository<GroupEvent, UUID> {
    @Modifying
    @Transactional
    @Query(value = """
        UPDATE group_events
        SET seats_taken = seats_taken + 1,
            updated_at = :now
        WHERE id = :eventId
          AND status = 'OPEN'
          AND seats_taken < capacity
          AND registration_opens_at <= :now
          AND :now < registration_closes_at
        """, nativeQuery = true)
    int tryReserveSeat(@Param("eventId") UUID eventId,
                       @Param("now") Instant now);

    @Modifying
    @Transactional
    @Query(value = """
        UPDATE group_events
        SET seats_taken = seats_taken - 1,
            updated_at = :now
        WHERE id = :eventId
          AND seats_taken > 0
        """, nativeQuery = true)
    int tryReleaseSeat(@Param("eventId") UUID eventId,
                       @Param("now") Instant now);

    // Read API. The order is part of each query (the Pageable must be unsorted), so the contract
    // order cannot be changed by a request. "status in :statuses" always receives a non-empty set
    // (every status when the caller sends no filter), which avoids a nullable parameter.

    /** Not yet ended: {@code ends_at >= now}; {@code starts_at ASC, id ASC}. */
    @Query("""
            select e from GroupEvent e
            where e.endsAt >= :now and e.status in :statuses
            order by e.startsAt asc, e.id asc
            """)
    Page<GroupEvent> findUpcoming(@Param("now") Instant now,
                                  @Param("statuses") Collection<GroupEventStatus> statuses,
                                  Pageable pageable);

    /** Already ended: {@code ends_at < now}; {@code starts_at DESC, id ASC}. */
    @Query("""
            select e from GroupEvent e
            where e.endsAt < :now and e.status in :statuses
            order by e.startsAt desc, e.id asc
            """)
    Page<GroupEvent> findPast(@Param("now") Instant now,
                              @Param("statuses") Collection<GroupEventStatus> statuses,
                              Pageable pageable);

    /** Every event; {@code starts_at ASC, id ASC}. */
    @Query("""
            select e from GroupEvent e
            where e.status in :statuses
            order by e.startsAt asc, e.id asc
            """)
    Page<GroupEvent> findEvery(@Param("statuses") Collection<GroupEventStatus> statuses,
                               Pageable pageable);

    /** Sets CANCELLED on an OPEN event. 0 when the event is missing or not OPEN. */
    @Modifying
    @Transactional
    @Query(value = """
        UPDATE group_events
        SET status = 'CANCELLED',
            updated_at = :now
        WHERE id = :eventId
          AND status = 'OPEN'
        """, nativeQuery = true)
    int tryCancelEvent(@Param("eventId") UUID eventId,
                       @Param("now") Instant now);
}
