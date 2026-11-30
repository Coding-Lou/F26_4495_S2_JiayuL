package com.jay.outdoor.activity.service;

import com.jay.outdoor.activity.entity.GroupEvent;
import com.jay.outdoor.activity.entity.GroupEventStatus;
import com.jay.outdoor.activity.repository.GroupEventRepository;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import org.junit.jupiter.api.Test;
import org.springframework.data.redis.RedisConnectionFailureException;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.SimpleTransactionStatus;

import java.time.Clock;
import java.util.Optional;
import java.util.UUID;

import static org.junit.jupiter.api.Assertions.assertDoesNotThrow;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/** Collaborator-level behaviour that needs failures a real Redis cannot be made to produce on demand. */
class GroupEventAdminServiceTests {

    private final GroupEventRepository repository = mock(GroupEventRepository.class);
    private final GroupEventService events = mock(GroupEventService.class);
    private final PlatformTransactionManager transactions = mock(PlatformTransactionManager.class);
    private final SimpleMeterRegistry meters = new SimpleMeterRegistry();
    private final GroupEventAdminService service =
            new GroupEventAdminService(repository, events, Clock.systemUTC(), transactions, meters);
    private final UUID id = UUID.randomUUID();

    GroupEventAdminServiceTests() {
        when(transactions.getTransaction(any())).thenReturn(new SimpleTransactionStatus());
    }

    @Test
    void aRedisFailureAfterTheCommitDoesNotHideTheCommittedCancel() {
        when(repository.tryCancelEvent(any(), any())).thenReturn(1);
        doThrow(new RedisConnectionFailureException("down")).when(events).syncAdmissionMeta(id);

        assertDoesNotThrow(() -> service.cancel(id));

        verify(transactions).commit(any());
        assertEquals(1.0, meters.counter("groupevent.admission.meta.sync.failed").count());
        assertEquals(1.0, meters.counter("groupevent.admin.cancel", "result", "cancelled").count());
    }

    @Test
    void theMetaIsSynchronisedOnlyAfterTheCommit() {
        when(repository.tryCancelEvent(any(), any())).thenReturn(1);
        org.mockito.InOrder order = org.mockito.Mockito.inOrder(transactions, events);

        service.cancel(id);

        order.verify(transactions).commit(any());
        order.verify(events).syncAdmissionMeta(id);
    }

    @Test
    void anUnknownEventRollsBackAndNeverTouchesRedis() {
        when(repository.tryCancelEvent(any(), any())).thenReturn(0);
        when(repository.findById(id)).thenReturn(Optional.empty());

        assertThrows(EventNotFoundException.class, () -> service.cancel(id));

        verify(transactions).rollback(any());
        verify(events, never()).syncAdmissionMeta(any());
    }

    @Test
    void aCompletedEventIsRefusedWithClosed() {
        GroupEvent completed = mock(GroupEvent.class);
        when(completed.getStatus()).thenReturn(GroupEventStatus.COMPLETED);
        when(repository.tryCancelEvent(any(), any())).thenReturn(0);
        when(repository.findById(id)).thenReturn(Optional.of(completed));

        EventRegistrationException ex = assertThrows(EventRegistrationException.class, () -> service.cancel(id));

        assertEquals(EventJoinReason.CLOSED, ex.getReason());
        verify(events, never()).syncAdmissionMeta(any());
    }

    @Test
    void anAlreadyCancelledEventIsASuccessAndRepairsTheMeta() {
        GroupEvent cancelled = mock(GroupEvent.class);
        when(cancelled.getStatus()).thenReturn(GroupEventStatus.CANCELLED);
        when(repository.tryCancelEvent(any(), any())).thenReturn(0);
        when(repository.findById(id)).thenReturn(Optional.of(cancelled));

        assertDoesNotThrow(() -> service.cancel(id));

        verify(events).syncAdmissionMeta(id);
        assertEquals(1.0, meters.counter("groupevent.admin.cancel", "result", "already_cancelled").count());
    }
}
