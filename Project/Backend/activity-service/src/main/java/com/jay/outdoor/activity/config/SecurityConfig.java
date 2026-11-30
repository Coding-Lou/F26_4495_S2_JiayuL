package com.jay.outdoor.activity.config;

import com.jay.outdoor.activity.security.KeycloakRealmRolesConverter;
import com.jay.outdoor.activity.security.RestAccessDeniedHandler;
import jakarta.servlet.DispatcherType;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.http.HttpMethod;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.config.http.SessionCreationPolicy;
import org.springframework.security.web.SecurityFilterChain;

/**
 * Every endpoint needs a valid token except the two public discovery reads (the event list and one
 * event by id). Creating and cancelling an event additionally need the realm role
 * {@code activity.security.admin-role} (default {@code event-admin}, mapped from the token's
 * {@code realm_access.roles}); registrations and a user's own records need any authenticated user.
 */
@Configuration
public class SecurityConfig {

    @Bean
    SecurityFilterChain securityFilterChain(
            HttpSecurity http,
            RestAccessDeniedHandler accessDeniedHandler,
            @Value("${activity.security.admin-role:event-admin}") String adminRole,
            @Value("${activity.perf-lab.enabled:false}") boolean perfLabEnabled
    ) throws Exception {
        http
                .csrf(csrf -> csrf.disable())
                .sessionManagement(session -> session.sessionCreationPolicy(SessionCreationPolicy.STATELESS))
                .authorizeHttpRequests(auth -> auth
                        .dispatcherTypeMatchers(DispatcherType.ERROR).permitAll()
                        .requestMatchers("/actuator/health", "/actuator/health/**", "/actuator/prometheus")
                        .permitAll()
                        // Test-only Performance Lab fault switch; the controller checks its own shared key.
                        .requestMatchers(request -> perfLabEnabled
                                && request.getRequestURI().startsWith("/internal/perf-lab/"))
                        .permitAll()
                        // Public discovery: exactly the event list and one event by id. The id must be a UUID,
                        // so no other path under /api/group-events (registrations/me, {id}/registrations/me,
                        // anything added later) can ever match this rule. Neither response carries a subject,
                        // an e-mail address or a registration record.
                        .requestMatchers(HttpMethod.GET, "/api/group-events").permitAll()
                        .requestMatchers(HttpMethod.GET,
                                "/api/group-events/{eventId:[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}}")
                        .permitAll()
                        .requestMatchers(HttpMethod.POST, "/api/group-events").hasRole(adminRole)
                        .requestMatchers(HttpMethod.POST, "/api/group-events/*/cancel").hasRole(adminRole)
                        .anyRequest().authenticated())
                .exceptionHandling(exception -> exception.accessDeniedHandler(accessDeniedHandler))
                .oauth2ResourceServer(oauth2 -> oauth2
                        .accessDeniedHandler(accessDeniedHandler)
                        .jwt(jwt -> jwt.jwtAuthenticationConverter(
                                KeycloakRealmRolesConverter.jwtAuthenticationConverter())));

        return http.build();
    }
}
