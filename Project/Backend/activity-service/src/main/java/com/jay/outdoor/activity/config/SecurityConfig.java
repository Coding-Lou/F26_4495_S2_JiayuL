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
 * Every endpoint needs a valid token. Creating and cancelling an event additionally need the realm
 * role {@code activity.security.admin-role} (default {@code event-admin}, mapped from the token's
 * {@code realm_access.roles}); reads and registrations stay open to any authenticated user.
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
