package com.jay.outdoor.activity.events;

import org.springframework.boot.context.properties.EnableConfigurationProperties;
import org.springframework.context.annotation.Configuration;

@Configuration
@EnableConfigurationProperties(DomainOutboxProperties.class)
public class EventsConfig {
}
