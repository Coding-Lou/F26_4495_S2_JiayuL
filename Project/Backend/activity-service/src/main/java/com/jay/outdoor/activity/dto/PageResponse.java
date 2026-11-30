package com.jay.outdoor.activity.dto;

import org.springframework.data.domain.Page;

import java.util.List;

/** The project's page envelope (as memory-service and plan-service); Spring Data's Page JSON is not a contract. */
public record PageResponse<T>(
        List<T> items,
        int page,
        int size,
        long totalItems,
        int totalPages
) {

    public static <T> PageResponse<T> of(Page<?> source, List<T> items) {
        return new PageResponse<>(
                items,
                source.getNumber(),
                source.getSize(),
                source.getTotalElements(),
                source.getTotalPages());
    }
}
