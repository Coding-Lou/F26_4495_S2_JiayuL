package com.jay.outdoor.activity.controller;

import com.jay.outdoor.activity.dto.CreateGroupEventRequest;
import com.jay.outdoor.activity.dto.GroupEventDetail;
import com.jay.outdoor.activity.dto.GroupEventResponse;
import com.jay.outdoor.activity.dto.GroupEventSummary;
import com.jay.outdoor.activity.dto.MyEventRegistration;
import com.jay.outdoor.activity.dto.MyRegistrationStatusResponse;
import com.jay.outdoor.activity.dto.PageResponse;
import com.jay.outdoor.activity.service.EventRegistrationService;
import com.jay.outdoor.activity.service.GroupEventAdminService;
import com.jay.outdoor.activity.service.GroupEventQueryService;
import com.jay.outdoor.activity.service.GroupEventService;
import com.jay.outdoor.activity.service.ReadQueries;
import jakarta.validation.Valid;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;

import java.util.UUID;

@RestController
@RequestMapping("/api/group-events")
public class GroupEventController {

    private final GroupEventService groupEventService;
    private final EventRegistrationService eventRegistrationService;
    private final GroupEventQueryService groupEventQueryService;
    private final GroupEventAdminService groupEventAdminService;

    public GroupEventController(
            GroupEventService groupEventService,
            EventRegistrationService eventRegistrationService,
            GroupEventQueryService groupEventQueryService,
            GroupEventAdminService groupEventAdminService
    ) {
        this.groupEventService = groupEventService;
        this.eventRegistrationService = eventRegistrationService;
        this.groupEventQueryService = groupEventQueryService;
        this.groupEventAdminService = groupEventAdminService;
    }

    // Read API. The parameters are taken as text so that every invalid value is a 400
    // VALIDATION_ERROR with errors[] (not Spring's type-mismatch body, and never clamped).

    @GetMapping
    public PageResponse<GroupEventSummary> list(
            @RequestParam(required = false) String page,
            @RequestParam(required = false) String size,
            @RequestParam(required = false) String scope,
            @RequestParam(required = false) String status
    ) {
        return groupEventQueryService.list(ReadQueries.eventList(page, size, scope, status));
    }

    /** A literal path: it never collides with {@code /{eventId}} (one segment) or {@code /{eventId}/registrations/me}. */
    @GetMapping("/registrations/me")
    public PageResponse<MyEventRegistration> myRegistrations(
            @AuthenticationPrincipal Jwt jwt,
            @RequestParam(required = false) String page,
            @RequestParam(required = false) String size,
            @RequestParam(required = false) String scope
    ) {
        String subject = validate(jwt);
        return groupEventQueryService.myRegistrations(subject, ReadQueries.registrationList(page, size, scope));
    }

    @GetMapping("/{eventId}")
    public GroupEventDetail get(@PathVariable UUID eventId) {
        return groupEventQueryService.get(eventId);
    }

    /** Admin only (security filter chain). Idempotent; existing registrations are not changed. */
    @PostMapping("/{eventId}/cancel")
    public ResponseEntity<Void> cancelEvent(@AuthenticationPrincipal Jwt jwt, @PathVariable UUID eventId) {
        validate(jwt);
        groupEventAdminService.cancel(eventId);
        return ResponseEntity.noContent().build();
    }


    @PostMapping
    public ResponseEntity<GroupEventResponse> create(
            @AuthenticationPrincipal Jwt jwt,
            @Valid @RequestBody CreateGroupEventRequest request
    ) {
        String subject = validate(jwt);

        return ResponseEntity.status(HttpStatus.CREATED)
                .body(GroupEventResponse.from(groupEventService.create(subject, request)));
    }

    @PostMapping("/{eventId}/registrations")
    public ResponseEntity<MyRegistrationStatusResponse> join(
            @AuthenticationPrincipal Jwt jwt,
            @PathVariable UUID eventId
    ) {
        String subject = validate(jwt);
        MyRegistrationStatusResponse result = eventRegistrationService.join(eventId, subject);
        HttpStatus status = result.status() == MyRegistrationStatusResponse.Status.QUEUED
                ? HttpStatus.ACCEPTED : HttpStatus.OK;
        return ResponseEntity.status(status).body(result);
    }

    @DeleteMapping("/{eventId}/registrations")
    public ResponseEntity<Void> cancel(
            @AuthenticationPrincipal Jwt jwt,
            @PathVariable UUID eventId
    ) {
        eventRegistrationService.cancel(eventId, validate(jwt));
        return ResponseEntity.noContent().build();
    }

    @GetMapping("/{eventId}/registrations/me")
    public ResponseEntity<MyRegistrationStatusResponse> getMyRegistrationStatus(
            @AuthenticationPrincipal Jwt jwt,
            @PathVariable UUID eventId
    ) {
        String subject = validate(jwt);
        return ResponseEntity.ok(eventRegistrationService.getMyRegistrationStatus(eventId, subject));
    }

    private String validate(Jwt jwt) {
        String subject = jwt == null ? null : jwt.getSubject();
        if (subject == null || subject.isBlank()) {
            throw new ResponseStatusException(HttpStatus.UNAUTHORIZED, "A valid user subject is required");
        }
        return subject;
    }
}
