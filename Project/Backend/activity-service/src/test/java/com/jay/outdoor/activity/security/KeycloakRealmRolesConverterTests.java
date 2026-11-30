package com.jay.outdoor.activity.security;

import org.junit.jupiter.api.Test;
import org.springframework.security.core.GrantedAuthority;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.security.oauth2.server.resource.authentication.JwtAuthenticationToken;

import java.time.Instant;
import java.util.Arrays;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.stream.Collectors;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;

class KeycloakRealmRolesConverterTests {

    private static Set<String> authorities(Map<String, Object> claims) {
        Jwt.Builder builder = Jwt.withTokenValue("t").header("alg", "none").subject("user-a")
                .issuedAt(Instant.now()).expiresAt(Instant.now().plusSeconds(60));
        claims.forEach(builder::claim);
        JwtAuthenticationToken token = (JwtAuthenticationToken) KeycloakRealmRolesConverter
                .jwtAuthenticationConverter().convert(builder.build());
        // Spring Security itself adds a FACTOR_BEARER authority; only roles and scopes are of interest.
        return token.getAuthorities().stream().map(GrantedAuthority::getAuthority)
                .filter(a -> a.startsWith("ROLE_") || a.startsWith("SCOPE_"))
                .collect(Collectors.toSet());
    }

    @Test
    void realmRolesBecomeRoleAuthorities() {
        Set<String> result = authorities(Map.of("realm_access",
                Map.of("roles", List.of("event-admin", "offline_access"))));
        assertEquals(Set.of("ROLE_event-admin", "ROLE_offline_access"), result);
    }

    @Test
    void scopesStillBecomeScopeAuthorities() {
        Set<String> result = authorities(Map.of("scope", "profile email",
                "realm_access", Map.of("roles", List.of("event-admin"))));
        assertEquals(Set.of("SCOPE_profile", "SCOPE_email", "ROLE_event-admin"), result);
    }

    @Test
    void anAbsentClaimYieldsNoRoles() {
        assertFalse(authorities(Map.of()).stream().anyMatch(a -> a.startsWith("ROLE_")));
    }

    @Test
    void malformedClaimsYieldNoRolesAndNoError() {
        Map<String, Object> nullRoles = new HashMap<>();
        nullRoles.put("roles", null);
        for (Object realmAccess : Arrays.asList("event-admin", 42, List.of("event-admin"), Map.of(),
                Map.of("roles", "event-admin"), Map.of("roles", Map.of("event-admin", true)), nullRoles)) {
            assertFalse(authorities(Map.of("realm_access", realmAccess)).stream().anyMatch(a -> a.startsWith("ROLE_")),
                    "claim " + realmAccess);
        }
    }

    @Test
    void nonStringAndBlankRolesAreSkipped() {
        Set<String> result = authorities(Map.of("realm_access",
                Map.of("roles", Arrays.asList("event-admin", null, 7, "", "  "))));
        assertEquals(Set.of("ROLE_event-admin"), result);
    }
}
