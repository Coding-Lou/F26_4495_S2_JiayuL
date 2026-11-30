package com.jay.outdoor.activity.support;

import org.springframework.security.core.authority.SimpleGrantedAuthority;
import org.springframework.test.web.servlet.request.RequestPostProcessor;

import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.jwt;

/**
 * Authenticated callers for MockMvc. {@code jwt()} installs the authorities directly (it bypasses the
 * application's JwtAuthenticationConverter); the converter itself is covered by AdminAuthorizationTests.
 */
public final class TestTokens {

    public static final String ADMIN_ROLE = "event-admin";

    private TestTokens() {
    }

    /** An ordinary authenticated user. */
    public static RequestPostProcessor user(String subject) {
        return jwt().jwt(token -> token.subject(subject));
    }

    /** A user holding the realm role required to create and cancel events. */
    public static RequestPostProcessor admin(String subject) {
        return jwt().jwt(token -> token.subject(subject))
                .authorities(new SimpleGrantedAuthority("ROLE_" + ADMIN_ROLE));
    }
}
