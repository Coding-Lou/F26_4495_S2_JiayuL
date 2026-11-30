package com.jay.outdoor.activity.config;

import com.jay.outdoor.activity.support.AbstractIntegrationTest;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.web.servlet.MockMvc;

import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

class SecurityConfigTests extends AbstractIntegrationTest {

    @Autowired
    private MockMvc mockMvc;

    @Test
    void healthEndpointIsPublic() throws Exception {
        mockMvc.perform(get("/actuator/health"))
                .andExpect(status().isOk());
    }

    @Test
    void personalAndAdministrativeEndpointsRequireAuthentication() throws Exception {
        // The event list and one event are public (homepage discovery); everything personal is not.
        mockMvc.perform(get("/api/group-events/registrations/me"))
                .andExpect(status().isUnauthorized());
        mockMvc.perform(post("/api/group-events"))
                .andExpect(status().isUnauthorized());
    }

    @Test
    void theEventListIsPublic() throws Exception {
        mockMvc.perform(get("/api/group-events"))
                .andExpect(status().isOk());
    }
}
