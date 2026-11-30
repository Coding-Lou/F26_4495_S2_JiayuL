package com.jay.outdoor.activity.config;

import com.jay.outdoor.activity.support.AbstractIntegrationTest;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.security.core.authority.SimpleGrantedAuthority;
import org.springframework.test.context.TestPropertySource;
import org.springframework.test.web.servlet.MockMvc;

import java.util.UUID;

import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.jwt;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/** {@code activity.security.admin-role} (env {@code ACTIVITY_ADMIN_ROLE}) chooses the required role. */
@TestPropertySource(properties = "activity.security.admin-role=ops-admin")
class AdminRoleConfigurationTests extends AbstractIntegrationTest {

    @Autowired
    MockMvc mockMvc;

    @Test
    void theConfiguredRoleReplacesTheDefault() throws Exception {
        UUID id = UUID.randomUUID();
        mockMvc.perform(post("/api/group-events/{id}/cancel", id)
                        .with(jwt().authorities(new SimpleGrantedAuthority("ROLE_event-admin"))))
                .andExpect(status().isForbidden());
        // The configured role passes authorization (the event does not exist, hence 404).
        mockMvc.perform(post("/api/group-events/{id}/cancel", id)
                        .with(jwt().authorities(new SimpleGrantedAuthority("ROLE_ops-admin"))))
                .andExpect(status().isNotFound());
    }
}
