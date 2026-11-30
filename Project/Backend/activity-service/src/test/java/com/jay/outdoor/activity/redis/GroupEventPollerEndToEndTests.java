package com.jay.outdoor.activity.redis;

import com.jay.outdoor.activity.dto.MyRegistrationStatusResponse;
import com.jay.outdoor.activity.entity.GroupEvent;
import com.jay.outdoor.activity.service.EventRegistrationService;
import com.jay.outdoor.activity.service.GroupEventService;
import com.jay.outdoor.activity.support.AbstractIntegrationTest;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.annotation.DirtiesContext;
import org.springframework.test.context.TestPropertySource;

import static com.jay.outdoor.activity.support.Eventually.await;
import static com.jay.outdoor.activity.support.GroupEventTestRequests.command;
import static org.junit.jupiter.api.Assertions.assertEquals;

/**
 * The real scheduled poller, no manual {@code pollOnce}. The context is discarded afterwards so
 * its poller cannot consume entries that other test classes drive by hand.
 */
@TestPropertySource(properties = {
        "activity.registration.poller.enabled=true",
        "activity.registration.poller.delay-ms=100"
})
@DirtiesContext
class GroupEventPollerEndToEndTests extends AbstractIntegrationTest {

    @Autowired
    EventRegistrationService registrations;
    @Autowired
    GroupEventService events;

    @Test
    void scheduledPollerConfirmsAJoinWithoutHelp() {
        GroupEvent event = events.create("organizer-a",
                command(Instant.now().plus(2, ChronoUnit.DAYS), 12, 24));

        assertEquals(MyRegistrationStatusResponse.Status.QUEUED,
                registrations.join(event.getId(), "user-a").status());

        await("the poller confirms the registration", () -> registrations
                .getMyRegistrationStatus(event.getId(), "user-a").status()
                == MyRegistrationStatusResponse.Status.CONFIRMED);
    }
}
