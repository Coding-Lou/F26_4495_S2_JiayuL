package com.jay.outdoor.activity.readcache;

import com.jay.outdoor.activity.dto.GroupEventSummary;
import com.jay.outdoor.activity.dto.PageResponse;
import com.jay.outdoor.activity.entity.GroupEvent;
import com.jay.outdoor.activity.service.GroupEventQueryService;
import com.jay.outdoor.activity.service.ReadQueries;
import org.junit.jupiter.api.Test;

import java.time.Clock;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.CyclicBarrier;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

/** P1: the bounded, epoch-invalidated event list cache. */
class EventListCacheIntegrationTests extends AbstractReadCacheTest {

    private static ReadCacheTestProps p() {
        ReadCacheTestProps p = ReadCacheTestProps.defaults();
        p.listTtl = Duration.ofSeconds(60);       // the TTL is not what these tests exercise
        return p;
    }

    private GroupEventQueryService service(ReadCacheStack s) {
        return new GroupEventQueryService(events, registrations, Clock.systemUTC(), s.cache, s.seats, s.lists, s.props, tx);
    }

    private GroupEventQueryService database() {
        return new GroupEventQueryService(events, registrations, Clock.systemUTC());
    }

    private static ReadQueries.EventList q(String page, String size, String scope, String status) {
        return ReadQueries.eventList(page, size, scope, status);
    }

    @Test
    void identicalQueriesShareOneDatabaseQueryAndEqualTheDatabaseAnswer() {
        newEvent("list-a");
        ReadCacheStack s = stack(p());
        GroupEventQueryService cached = service(s);
        ReadQueries.EventList query = q("0", "10", "upcoming", null);
        PageResponse<GroupEventSummary> first = cached.list(query);
        for (int i = 0; i < 19; i++) {
            assertEquals(first, cached.list(query));
        }
        assertEquals(1, s.listLoads(), "20 identical reads, one list query");
        assertEquals(19, s.count("otc.cache.requests", "resource", "event_list", "layer", "l1", "outcome", "hit"));
        assertEquals(database().list(query), first, "the cached page is the database page");
    }

    @Test
    void differentNormalizedQueriesAreSeparateKeys() {
        newEvent("list-b");
        ReadCacheStack s = stack(p());
        GroupEventQueryService cached = service(s);
        cached.list(q("0", "10", "upcoming", null));
        cached.list(q("0", "20", "upcoming", null));
        cached.list(q("0", "10", "all", null));
        cached.list(q("0", "10", "all", "OPEN"));
        cached.list(q("1", "10", "all", "OPEN"));
        assertEquals(5, s.listLoads());
    }

    @Test
    void aCreatedEventAppearsOnlyAfterItsInvalidationIsDelivered() {
        ReadCacheStack s = stack(p());
        drain(s);
        GroupEventQueryService cached = service(s);
        ReadQueries.EventList query = q("0", "5", "upcoming", null);
        long before = cached.list(query).totalItems();
        newEvent("list-created");
        assertEquals(before, cached.list(query).totalItems(), "inside the commit-to-invalidation window the cached page is served");
        drain(s);
        assertEquals(before + 1, cached.list(query).totalItems(), "the invalidation made every cached page obsolete");
        assertEquals(database().list(query).totalItems(), cached.list(query).totalItems());
    }

    @Test
    void aCancelledEventLeavesTheCachedOpenListAfterInvalidation() {
        GroupEvent event = newEvent("list-cancel");
        ReadCacheStack s = stack(p());
        drain(s);
        GroupEventQueryService cached = service(s);
        ReadQueries.EventList open = q("0", "50", "all", "OPEN");
        ReadQueries.EventList cancelled = q("0", "50", "all", "CANCELLED");
        long openBefore = cached.list(open).totalItems();
        long cancelledBefore = cached.list(cancelled).totalItems();

        assertEquals(1, events.tryCancelEvent(event.getId(), java.time.Instant.now()));
        assertEquals(openBefore, cached.list(open).totalItems(), "still the old page before delivery");
        drain(s);
        assertEquals(openBefore - 1, cached.list(open).totalItems());
        assertEquals(cancelledBefore + 1, cached.list(cancelled).totalItems());
    }

    @Test
    void pagesBeyondTheLimitAreNotCached() {
        ReadCacheTestProps props = p();
        props.listMaxPage = 2;
        ReadCacheStack s = stack(props);
        GroupEventQueryService cached = service(s);
        cached.list(q("5", "10", "all", null));
        cached.list(q("5", "10", "all", null));
        assertEquals(2, s.listLoads(), "page 5 is above list.max-page");
        cached.list(q("1", "10", "all", null));
        cached.list(q("1", "10", "all", null));
        assertEquals(3, s.listLoads(), "page 1 is cached");
    }

    @Test
    void theNumberOfCachedKeysIsBounded() {
        ReadCacheTestProps props = p();
        props.listMaxSize = 20;
        ReadCacheStack s = stack(props);
        GroupEventQueryService cached = service(s);
        for (int size = 1; size <= 50; size++) {
            for (int page = 0; page <= 2; page++) {
                cached.list(q(Integer.toString(page), Integer.toString(size), "all", null));
            }
        }
        await("size eviction caught up", () -> s.lists.size() <= 20);
    }

    @Test
    void aPageLoadedWhileAnInvalidationArrivesIsNotStored() throws Exception {
        ReadCacheStack s = stack(p());
        ReadQueries.EventList query = q("0", "10", "all", null);
        CountDownLatch loading = new CountDownLatch(1);
        CountDownLatch release = new CountDownLatch(1);
        PageResponse<GroupEventSummary> page = database().list(query);
        Future<PageResponse<GroupEventSummary>> slow = async(() -> s.lists.get(query, () -> {
            loading.countDown();
            try {
                release.await(10, TimeUnit.SECONDS);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
            return page;
        }));
        assertTrue(loading.await(5, TimeUnit.SECONDS));
        s.l1.invalidate(UUID.randomUUID(), 1);                         // an event changed while the page was loading
        release.countDown();
        slow.get(5, TimeUnit.SECONDS);

        AtomicInteger reloads = new AtomicInteger();
        s.lists.get(query, () -> {
            reloads.incrementAndGet();
            return page;
        });
        assertEquals(1, reloads.get(), "the page built before the invalidation was not cached");
    }

    @Test
    void aShortTtlBoundsTheStalenessEvenWithoutAnyInvalidation() throws Exception {
        ReadCacheTestProps props = p();
        props.listTtl = Duration.ofMillis(200);
        ReadCacheStack s = stack(props);
        GroupEventQueryService cached = service(s);
        ReadQueries.EventList query = q("0", "10", "all", null);
        cached.list(query);
        cached.list(query);
        assertEquals(1, s.listLoads());
        Thread.sleep(350);
        cached.list(query);
        assertEquals(2, s.listLoads());
    }

    @Test
    void hundredConcurrentIdenticalMissesCauseOneListQuery() throws Exception {
        ReadCacheStack s = stack(p());
        ReadQueries.EventList query = q("0", "10", "all", null);
        PageResponse<GroupEventSummary> page = database().list(query);
        CountDownLatch loading = new CountDownLatch(1);
        CountDownLatch release = new CountDownLatch(1);
        AtomicInteger loads = new AtomicInteger();
        List<Future<PageResponse<GroupEventSummary>>> all = new ArrayList<>();
        all.add(async(() -> s.lists.get(query, () -> {
            loads.incrementAndGet();
            loading.countDown();
            try {
                release.await(10, TimeUnit.SECONDS);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
            return page;
        })));
        assertTrue(loading.await(5, TimeUnit.SECONDS));
        for (int i = 0; i < 99; i++) {
            all.add(async(() -> s.lists.get(query, () -> {
                loads.incrementAndGet();
                return page;
            })));
        }
        await("99 followers joined", () -> s.count("otc.cache.rebuild.followers", "scope", "local_list") == 99);
        release.countDown();
        for (Future<PageResponse<GroupEventSummary>> f : all) {
            assertEquals(page, f.get(10, TimeUnit.SECONDS));
        }
        assertEquals(1, loads.get());
    }
}
