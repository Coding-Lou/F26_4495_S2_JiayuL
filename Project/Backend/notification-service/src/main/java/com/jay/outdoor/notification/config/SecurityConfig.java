package com.jay.outdoor.notification.config;

import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.config.http.SessionCreationPolicy;
import org.springframework.security.core.userdetails.UserDetailsService;
import org.springframework.security.provisioning.InMemoryUserDetailsManager;
import org.springframework.security.web.SecurityFilterChain;

/**
 * This service has no public business API and needs no identity provider: only the health and
 * Prometheus endpoints are open, and the lab endpoints when (and only when) the lab flag is on;
 * those check their own shared key. Everything else is denied.
 */
@Configuration
public class SecurityConfig {

    /** No local users exist; this also stops Boot from generating a throw-away password at startup. */
    @Bean
    UserDetailsService noUsers() {
        return new InMemoryUserDetailsManager();
    }

    @Bean
    SecurityFilterChain securityFilterChain(HttpSecurity http, NotificationProperties properties) {
        boolean lab = properties.perfLab().enabled();
        http
                .csrf(csrf -> csrf.disable())
                .sessionManagement(session -> session.sessionCreationPolicy(SessionCreationPolicy.STATELESS))
                .authorizeHttpRequests(auth -> auth
                        .requestMatchers("/actuator/health", "/actuator/health/**", "/actuator/prometheus")
                        .permitAll()
                        .requestMatchers(request -> lab && request.getRequestURI().startsWith("/internal/perf-lab/"))
                        .permitAll()
                        .anyRequest().denyAll());
        return http.build();
    }
}
