package com.jay.outdoor.activity.perflab;

import com.jay.outdoor.activity.readcache.AbstractReadCacheTest;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.context.TestPropertySource;
import org.springframework.test.web.servlet.MockMvc;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/** E18 scratch benchmark: key protected, only the scratch schema is touched, the live definitions are copied, cleanup works. */
@TestPropertySource(properties = {
        "activity.perf-lab.enabled=true",
        "activity.perf-lab.key=lab-secret-key"
})
class TriggerCostLabControllerTests extends AbstractReadCacheTest {

    private static final String BASE = "/internal/perf-lab/events/e18";
    private static final String HEADER = "X-Perf-Lab-Key";
    private static final JsonMapper JSON = JsonMapper.builder().build();

    @Autowired
    MockMvc mockMvc;

    @AfterEach
    void dropScratch() {
        jdbc.execute("DROP SCHEMA IF EXISTS perflab_e18 CASCADE");
    }

    // -------------------------------------------------------------------------- pure helpers

    @Test
    void theTriggerFunctionNameIsReadFromTheLiveDefinition() {
        assertEquals("group_events_revision", TriggerCostLabController.functionOf(
                "CREATE TRIGGER trg_group_events_revision BEFORE UPDATE ON public.group_events FOR EACH ROW EXECUTE FUNCTION group_events_revision()"));
        assertEquals("group_events_cache_outbox", TriggerCostLabController.functionOf(
                "CREATE TRIGGER t AFTER INSERT OR UPDATE ON public.group_events FOR EACH ROW EXECUTE FUNCTION public.group_events_cache_outbox()"));
        assertThrows(IllegalStateException.class, () -> TriggerCostLabController.functionOf("CREATE TRIGGER x"));
    }

    @Test
    void theScratchRewriteMovesTheTableAndTheFunctionAndNothingElse() {
        String live = "CREATE TRIGGER trg_group_events_revision BEFORE UPDATE ON public.group_events FOR EACH ROW EXECUTE FUNCTION group_events_revision()";
        assertEquals("CREATE TRIGGER trg_group_events_revision BEFORE UPDATE ON perflab_e18.group_events FOR EACH ROW EXECUTE FUNCTION perflab_e18.group_events_revision()",
                TriggerCostLabController.scratchTrigger(live));
        assertThrows(IllegalStateException.class, () -> TriggerCostLabController.scratchTrigger(
                "CREATE TRIGGER t BEFORE UPDATE ON public.event_registrations FOR EACH ROW EXECUTE FUNCTION f()"));
        assertEquals("CREATE OR REPLACE FUNCTION perflab_e18.f() RETURNS trigger AS $$ BEGIN RETURN NEW; END $$",
                TriggerCostLabController.scratchFunction("CREATE OR REPLACE FUNCTION public.f() RETURNS trigger AS $$ BEGIN RETURN NEW; END $$", "f"));
        assertThrows(IllegalStateException.class, () -> TriggerCostLabController.scratchFunction("CREATE FUNCTION f()", "f"));
    }

    @Test
    void percentilesAreNearestRankAndEmptyIsZero() {
        long[] v = {5, 1, 4, 2, 3, 10, 9, 8, 7, 6};
        assertEquals(1, TriggerCostLabController.percentile(v, 0));
        assertEquals(5, TriggerCostLabController.percentile(v, 50));
        assertEquals(10, TriggerCostLabController.percentile(v, 95));
        assertEquals(10, TriggerCostLabController.percentile(v, 100));
        assertEquals(0, TriggerCostLabController.percentile(new long[0], 50));
        assertEquals(5.5, TriggerCostLabController.mean(v));
        assertEquals(5, v[0], "the input array is not sorted in place");
    }

    // -------------------------------------------------------------------------- endpoints

    @Test
    void everyEndpointRefusesAMissingOrWrongKeyAndCreatesNothing() throws Exception {
        mockMvc.perform(post(BASE + "/setup")).andExpect(status().isForbidden());
        mockMvc.perform(post(BASE + "/setup").header(HEADER, "nope")).andExpect(status().isForbidden());
        mockMvc.perform(post(BASE + "/run?variant=FULL&count=1")).andExpect(status().isForbidden());
        mockMvc.perform(post(BASE + "/teardown").header(HEADER, "nope")).andExpect(status().isForbidden());
        mockMvc.perform(get(BASE + "/state")).andExpect(status().isForbidden());
        assertFalse(schemaExists());
    }

    @Test
    void runBeforeSetupIsAConflictAndParametersAreValidated() throws Exception {
        mockMvc.perform(post(BASE + "/run?variant=FULL&count=1").header(HEADER, "lab-secret-key")).andExpect(status().isConflict());
        mockMvc.perform(post(BASE + "/run?variant=NOPE&count=1").header(HEADER, "lab-secret-key")).andExpect(status().isBadRequest());
        mockMvc.perform(post(BASE + "/run?variant=FULL&count=0").header(HEADER, "lab-secret-key")).andExpect(status().isBadRequest());
        mockMvc.perform(post(BASE + "/run?variant=FULL&count=100000").header(HEADER, "lab-secret-key")).andExpect(status().isBadRequest());
        mockMvc.perform(post(BASE + "/run?variant=FULL&kind=other&count=1").header(HEADER, "lab-secret-key")).andExpect(status().isBadRequest());
    }

    @Test
    void theBenchmarkRunsOnlyInTheScratchSchemaAndShowsWhatEachTriggerDoes() throws Exception {
        String liveIdentityBefore = jdbc.queryForObject("SELECT relreplident::text FROM pg_class WHERE oid = 'public.group_events'::regclass", String.class);
        long productionRegistrations = jdbc.queryForObject("SELECT count(*) FROM event_registrations", Long.class);
        long productionEvents = jdbc.queryForObject("SELECT count(*) FROM group_events", Long.class);
        long productionCacheOutbox = jdbc.queryForObject("SELECT count(*) FROM cache_invalidation_outbox", Long.class);
        long productionDomainOutbox = jdbc.queryForObject("SELECT count(*) FROM registration_domain_outbox", Long.class);
        long productionTriggers = jdbc.queryForObject("SELECT count(*) FROM pg_trigger WHERE tgrelid = 'public.group_events'::regclass AND tgenabled = 'O' AND NOT tgisinternal", Long.class);

        mockMvc.perform(post(BASE + "/setup").header(HEADER, "lab-secret-key"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.schema").value("perflab_e18"))
                .andExpect(jsonPath("$.triggersRecreatedFromLiveDefinitions.length()").value(2));
        assertTrue(schemaExists());

        // BARE: no trigger, no domain outbox row: nothing but the three table statements.
        JsonNode bare = run("BARE", "registration", 20);
        assertEquals(20, bare.get("measured").asInt());
        assertEquals(20, bare.get("latencyMicros").size());
        assertEquals(20, bare.get("walBytes").size());
        assertEquals("DEFAULT", bare.get("replicaIdentity").asString());
        assertFalse(bare.get("triggersEnabled").asBoolean());
        assertEquals(0, bare.get("rowsAfter").get("revisionDelta").asLong());
        assertEquals(0, bare.get("rowsAfter").get("cacheOutboxRowsDelta").asLong());
        assertEquals(0, bare.get("rowsAfter").get("domainOutboxRowsDelta").asLong());
        assertEquals(70, bare.get("rowsAfter").get("seatsTakenDelta").asLong(), "20 measured + 50 warm-up registrations took a seat each");

        // OUTBOX: the V5 insert is added, still no trigger.
        JsonNode outbox = run("OUTBOX", "registration", 20);
        assertEquals(70, outbox.get("rowsAfter").get("domainOutboxRowsDelta").asLong());
        assertEquals(0, outbox.get("rowsAfter").get("cacheOutboxRowsDelta").asLong());
        assertEquals(4, outbox.get("statementsPerTransaction").asInt());

        // TRIGGERS and FULL: a seat change must NOT advance the revision and must NOT write a cache invalidation row.
        JsonNode triggers = run("TRIGGERS", "registration", 20);
        assertTrue(triggers.get("triggersEnabled").asBoolean());
        assertEquals(0, triggers.get("rowsAfter").get("revisionDelta").asLong(), "seats_taken changes never advance the revision");
        assertEquals(0, triggers.get("rowsAfter").get("cacheOutboxRowsDelta").asLong());
        JsonNode full = run("FULL", "registration", 20);
        assertEquals("FULL", full.get("replicaIdentity").asString());
        assertEquals(0, full.get("rowsAfter").get("revisionDelta").asLong());
        assertEquals(0, full.get("rowsAfter").get("cacheOutboxRowsDelta").asLong());

        // A metadata change, in contrast, advances the revision once and writes one invalidation row each.
        JsonNode meta = run("FULL", "metadata", 20);
        assertEquals(70, meta.get("rowsAfter").get("revisionDelta").asLong());
        assertEquals(70, meta.get("rowsAfter").get("cacheOutboxRowsDelta").asLong());
        assertEquals(1, meta.get("statementsPerTransaction").asInt());
        assertTrue(meta.get("walBytesPerTransaction").get("p50").asLong() > 0);

        // Production tables, triggers and replica identity are untouched.
        assertEquals(liveIdentityBefore, jdbc.queryForObject("SELECT relreplident::text FROM pg_class WHERE oid = 'public.group_events'::regclass", String.class));
        assertEquals(productionRegistrations, jdbc.queryForObject("SELECT count(*) FROM event_registrations", Long.class));
        assertEquals(productionEvents, jdbc.queryForObject("SELECT count(*) FROM group_events", Long.class));
        assertEquals(productionCacheOutbox, jdbc.queryForObject("SELECT count(*) FROM cache_invalidation_outbox", Long.class));
        assertEquals(productionDomainOutbox, jdbc.queryForObject("SELECT count(*) FROM registration_domain_outbox", Long.class));
        assertEquals(productionTriggers, jdbc.queryForObject("SELECT count(*) FROM pg_trigger WHERE tgrelid = 'public.group_events'::regclass AND tgenabled = 'O' AND NOT tgisinternal", Long.class));

        mockMvc.perform(post(BASE + "/teardown").header(HEADER, "lab-secret-key"))
                .andExpect(status().isOk()).andExpect(jsonPath("$.exists").value(false));
        assertFalse(schemaExists());
    }

    private JsonNode run(String variant, String kind, int count) throws Exception {
        String body = mockMvc.perform(post(BASE + "/run?variant=" + variant + "&kind=" + kind + "&count=" + count + "&warmup=50&samples=true")
                        .header(HEADER, "lab-secret-key"))
                .andExpect(status().isOk()).andReturn().getResponse().getContentAsString();
        return JSON.readTree(body);
    }

    private boolean schemaExists() {
        return Boolean.TRUE.equals(jdbc.queryForObject("SELECT EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'perflab_e18')", Boolean.class));
    }
}
