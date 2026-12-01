package com.jay.outdoor.activity.readcache;

import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.web.context.request.RequestContextHolder;
import org.springframework.web.context.request.ServletRequestAttributes;

import java.util.Map;
import java.util.concurrent.atomic.AtomicInteger;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

/** L0: request-scoped memoization. */
class RequestScopedCacheTests {

    private final RequestScopedCache l0 = new RequestScopedCache(new ReadCacheMetrics(new SimpleMeterRegistry()));

    @AfterEach
    void clean() {
        RequestContextHolder.resetRequestAttributes();
    }

    private static ServletRequestAttributes newRequest(String user) {
        MockHttpServletRequest request = new MockHttpServletRequest();
        request.setRemoteUser(user);
        ServletRequestAttributes attributes = new ServletRequestAttributes(request);
        RequestContextHolder.setRequestAttributes(attributes);
        return attributes;
    }

    private static RequestScopedCache.Key key(String id) {
        return new RequestScopedCache.Key("event_detail", id);
    }

    @Test
    void twoReadsOfOneKeyInOneRequestRunTheLoaderOnce() {
        newRequest("alice");
        AtomicInteger loads = new AtomicInteger();
        String first = l0.memoize(key("e1"), () -> "value-" + loads.incrementAndGet());
        String second = l0.memoize(key("e1"), () -> "value-" + loads.incrementAndGet());
        assertEquals("value-1", first);
        assertEquals("value-1", second);
        assertEquals(1, loads.get());
    }

    @Test
    void differentKeysAreIndependent() {
        newRequest("alice");
        AtomicInteger loads = new AtomicInteger();
        l0.memoize(key("e1"), loads::incrementAndGet);
        l0.memoize(key("e2"), loads::incrementAndGet);
        l0.memoize(new RequestScopedCache.Key("event_seats", "e1"), loads::incrementAndGet);
        assertEquals(3, loads.get());
    }

    @Test
    void differentRequestsNeverShareState() {
        AtomicInteger loads = new AtomicInteger();
        newRequest("alice");
        l0.memoize(key("e1"), loads::incrementAndGet);
        RequestContextHolder.resetRequestAttributes();
        newRequest("alice");
        l0.memoize(key("e1"), loads::incrementAndGet);
        assertEquals(2, loads.get(), "a second request must load again");
    }

    @Test
    void oneUsersRequestLocalValueIsNeverSeenByAnotherUser() {
        newRequest("alice");
        assertEquals("alice-private", l0.memoize(key("e1"), () -> "alice-private"));
        RequestContextHolder.resetRequestAttributes();
        newRequest("bob");
        assertEquals("bob-private", l0.memoize(key("e1"), () -> "bob-private"));
    }

    @Test
    void anErrorIsPropagatedAndDoesNotPoisonTheRestOfTheRequest() {
        newRequest("alice");
        assertThrows(IllegalStateException.class, () -> l0.memoize(key("e1"), () -> {
            throw new IllegalStateException("origin failed");
        }));
        assertEquals("recovered", l0.memoize(key("e1"), () -> "recovered"));
        // and the failure is not remembered for the next request either
        RequestContextHolder.resetRequestAttributes();
        newRequest("alice");
        assertEquals("fresh", l0.memoize(key("e1"), () -> "fresh"));
    }

    @Test
    void anAbsentResultIsRemembered() {
        newRequest("alice");
        AtomicInteger loads = new AtomicInteger();
        assertNull(l0.memoize(key("missing"), () -> {
            loads.incrementAndGet();
            return null;
        }));
        assertNull(l0.memoize(key("missing"), () -> {
            loads.incrementAndGet();
            return "should not run";
        }));
        assertEquals(1, loads.get());
    }

    @Test
    @SuppressWarnings("unchecked")
    void stateIsReleasedWhenTheRequestCompletes() {
        ServletRequestAttributes attributes = newRequest("alice");
        l0.memoize(key("e1"), () -> "v");
        Map<Object, Object> map = (Map<Object, Object>) attributes.getAttribute(RequestScopedCache.ATTRIBUTE,
                ServletRequestAttributes.SCOPE_REQUEST);
        assertEquals(1, map.size());
        attributes.requestCompleted();
        assertTrue(map.isEmpty(), "the container's completion callback must drop the request-local state");
    }

    @Test
    void outsideARequestThereIsNoMemoization() {
        AtomicInteger loads = new AtomicInteger();
        l0.memoize(key("e1"), loads::incrementAndGet);
        l0.memoize(key("e1"), loads::incrementAndGet);
        assertEquals(2, loads.get());
    }

    @Test
    void theNumberOfEntriesPerRequestIsBounded() {
        newRequest("alice");
        for (int i = 0; i < RequestScopedCache.MAX_ENTRIES + 10; i++) {
            l0.memoize(key("e" + i), () -> "v");
        }
        AtomicInteger loads = new AtomicInteger();
        l0.memoize(key("e" + (RequestScopedCache.MAX_ENTRIES + 5)), loads::incrementAndGet);
        assertEquals(1, loads.get(), "beyond the bound entries are not retained");
    }
}
