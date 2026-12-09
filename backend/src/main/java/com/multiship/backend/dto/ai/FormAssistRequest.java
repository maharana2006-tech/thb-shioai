package com.multiship.backend.dto.ai;

import jakarta.validation.Valid;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;
import lombok.Data;

import java.util.List;
import java.util.Map;

/**
 * One turn of the guided "Fill with AI" flow on the New Shipment form. The
 * browser sends the conversation so far plus a snapshot of the form; the
 * server keeps no state of its own.
 */
@Data
public class FormAssistRequest {

    /** The operator's latest message. Empty on the opening turn. */
    @Size(max = 4000)
    private String message;

    /** Earlier turns, oldest first. */
    @Valid
    @Size(max = 100)
    private List<ChatRequest.Turn> history;

    @NotNull
    @Valid
    private Snapshot snapshot;

    @Data
    public static class Snapshot {
        /** Current form values (sender, recipient, carrier, weight, ...). */
        private Map<String, Object> values;
        /** Field path → validation message from the form's own schema. */
        private Map<String, String> errors;
        @NotNull
        @Valid
        private Options options;
    }

    @Data
    public static class Options {
        @Size(max = 500) private List<ClientOption> clients;
        @Size(max = 500) private List<AccountOption> accounts;
        @Size(max = 500) private List<ServiceOption> services;
        @Size(max = 500) private List<PackageOption> packages;
    }

    public record ClientOption(String code, String name) { }
    public record AccountOption(String carrier, String accountNumber, String name, boolean isDefault) { }
    public record ServiceOption(Long id, String carrier, String name, String scope, String serviceCode) { }
    public record PackageOption(String code, String name, String carrier) { }
}
