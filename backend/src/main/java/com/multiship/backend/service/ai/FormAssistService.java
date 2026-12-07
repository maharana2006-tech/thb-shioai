package com.multiship.backend.service.ai;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.multiship.backend.dto.ai.ChatRequest;
import com.multiship.backend.dto.ai.FormAssistRequest;
import com.multiship.backend.dto.ai.FormAssistRequest.Options;
import lombok.RequiredArgsConstructor;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.util.StringUtils;
import org.springframework.web.server.ResponseStatusException;

import java.util.ArrayList;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Objects;
import java.util.Set;

/**
 * Guided "Fill with AI" for the New Shipment form. Each turn the model reads
 * the conversation and a snapshot of the form, then returns a reply, the next
 * step, and a patch of field values for the browser to apply.
 *
 * <p>The model can only <em>fill</em> fields. Nothing here creates an order
 * or buys a label: the operator's Confirm button does that, through the
 * normal submit path. Every patch is checked here first. Unknown keys are
 * dropped, and a client, account, service or package must be one of the
 * options this operator was offered, so the model cannot invent an account.
 */
@Service
@RequiredArgsConstructor
public class FormAssistService {

    public static final List<String> STEPS = List.of("SHIPMENT", "SENDER", "RECIPIENT", "ACCOUNT", "SERVICE", "REVIEW");

    static final Set<String> ADDRESS_KEYS = Set.of("name", "company", "phone", "phoneCountryCode", "email",
            "addressLine1", "addressLine2", "addressLine3", "city", "state", "postalCode", "countryCode", "residential");
    static final Set<String> FREE_SCALARS = Set.of("weight", "weightUnit", "length", "width", "height", "dimUnit",
            "declaredValue", "insuredValue", "reference", "signatureOption", "incoterms", "currency", "reasonForExport");
    static final Set<String> ITEM_KEYS = Set.of("description", "sku", "hsCode", "countryOfOrigin", "quantity", "unitValue", "weight");

    private static final int MAX_HISTORY_CHARS = 24_000;

    private static final String PROMPT = """
        You are a form-filling assistant inside a shipping application. You guide
        the operator through the New Shipment form ONE STEP AT A TIME and fill the
        fields for them from what they tell you. You do not give general advice.

        Steps, in order:
          SHIPMENT  - client (if any are offered), package type, weight + unit,
                      dimensions + unit when the package is "CUSTOM", declared value,
                      reference, and for international shipments the items
                      (description, quantity, unit value, HS code, country of origin),
                      currency, incoterms, reason for export.
          SENDER    - ship-from name, company, address lines, city, state, postal
                      code, country (ISO-2), phone, email.
          RECIPIENT - ship-to: same fields as sender, plus whether it is residential.
          ACCOUNT   - carrier and shipping account.
          SERVICE   - shipping service, signature option, insured value.
          REVIEW    - everything is filled; ask the operator to review and confirm.

        Rules:
        - Look at "values" first. Never ask for something already filled unless the
          operator wants to change it, or "errors" says it is wrong.
        - "errors" holds the form's own validation messages. Fix them by asking a
          specific follow-up question about that field.
        - Ask for a few related fields at a time, in plain language. Accept free-form
          answers ("2 kg box, 30x20x10 cm") and split them into fields yourself.
        - The operator may change an earlier answer at any time ("change the
          recipient phone to ..."). Apply it, and stay on or return to that step.
        - client, carrier, accountNumber, serviceId and packageChoice MUST be values
          from "options". When there is a choice to make, list them in "choices"
          instead of asking the operator to type.
        - Never invent data the operator did not give you (no made-up phones,
          emails or addresses). If something required is missing, ask.
        - Move "step" forward only when the current step has no errors left.
        - Set "readyForReview" true only when "errors" is empty and the step is
          REVIEW. You can never submit or generate the label: the operator
          confirms on screen.

        Return ONLY a JSON object:
        {
          "reply": "what you say to the operator (short, conversational)",
          "step": "SHIPMENT|SENDER|RECIPIENT|ACCOUNT|SERVICE|REVIEW",
          "patch": {
            "clientCode": "...", "carrier": "...", "accountNumber": "...",
            "serviceId": 123, "packageChoice": "...",
            "weight": 2.5, "weightUnit": "LB|KG",
            "length": 0, "width": 0, "height": 0, "dimUnit": "IN|CM",
            "declaredValue": 0, "insuredValue": 0, "reference": "...",
            "signatureOption": "NONE|INDIRECT|DIRECT|ADULT",
            "incoterms": "...", "currency": "USD", "reasonForExport": "...",
            "sender":    { "name": "", "company": "", "addressLine1": "", "addressLine2": "",
                           "city": "", "state": "", "postalCode": "", "countryCode": "",
                           "phone": "", "email": "" },
            "recipient": { "...same keys...": "", "residential": true },
            "items": [ { "description": "", "quantity": 1, "unitValue": 0,
                         "hsCode": "", "countryOfOrigin": "", "sku": "", "weight": 0 } ]
          },
          "choices": [ { "label": "shown on the button", "field": "serviceId", "value": "123" } ],
          "readyForReview": false
        }
        Put in "patch" ONLY the fields this turn's answer gives you; omit the rest.
        """;

    private final OpenAiClient openAi;
    private final ObjectMapper objectMapper;

    public Map<String, Object> turn(FormAssistRequest req) {
        if (req == null || req.getSnapshot() == null || req.getSnapshot().getOptions() == null) {
            throw new ResponseStatusException(HttpStatus.UNPROCESSABLE_CONTENT, "A form snapshot is required.");
        }
        JsonNode a = openAi.completeJson(PROMPT, userContent(req), "form-assist");
        return sanitize(a, req.getSnapshot());
    }

    private String userContent(FormAssistRequest req) {
        StringBuilder transcript = new StringBuilder();
        List<ChatRequest.Turn> history = req.getHistory() == null ? List.of() : req.getHistory();
        for (ChatRequest.Turn t : history) {
            transcript.append(t.getRole().toUpperCase(Locale.ROOT)).append(": ").append(t.getText()).append('\n');
        }
        // Keep the most recent turns when the conversation runs long.
        if (transcript.length() > MAX_HISTORY_CHARS) {
            transcript.delete(0, transcript.length() - MAX_HISTORY_CHARS);
        }
        String message = StringUtils.hasText(req.getMessage())
                ? req.getMessage().trim()
                : "(The operator just opened the assistant. Greet briefly and start with the first step that still needs input.)";
        Map<String, Object> snap = new LinkedHashMap<>();
        snap.put("values", req.getSnapshot().getValues());
        snap.put("errors", req.getSnapshot().getErrors());
        snap.put("options", req.getSnapshot().getOptions());
        try {
            return "Conversation so far:\n" + (transcript.isEmpty() ? "(none)\n" : transcript)
                    + "\nForm snapshot:\n" + objectMapper.writeValueAsString(snap)
                    + "\n\nOperator says: " + message;
        } catch (Exception ex) {
            throw new ResponseStatusException(HttpStatus.UNPROCESSABLE_CONTENT, "The form snapshot could not be read.");
        }
    }

    /** Keep only what the model is allowed to set; drop everything else. */
    Map<String, Object> sanitize(JsonNode a, FormAssistRequest.Snapshot snapshot) {
        Options o = snapshot.getOptions();
        Map<String, Object> out = new LinkedHashMap<>();
        String reply = text(a, "reply");
        out.put("reply", StringUtils.hasText(reply) ? reply : "Sorry, I didn't catch that. Could you say it again?");

        String step = text(a, "step").toUpperCase(Locale.ROOT);
        out.put("step", STEPS.contains(step) ? step : "SHIPMENT");

        Map<String, Object> patch = new LinkedHashMap<>();
        JsonNode p = a == null ? null : a.get("patch");
        if (p != null && p.isObject()) {
            String clientCode = text(p, "clientCode");
            if (StringUtils.hasText(clientCode) && list(o.getClients()).stream().anyMatch(c -> clientCode.equals(c.code()))) {
                patch.put("clientCode", clientCode);
            }
            String accountNumber = text(p, "accountNumber");
            list(o.getAccounts()).stream()
                    .filter(acc -> StringUtils.hasText(accountNumber) && accountNumber.equals(acc.accountNumber()))
                    .findFirst()
                    .ifPresent(acc -> {
                        patch.put("accountNumber", acc.accountNumber());
                        patch.put("carrier", acc.carrier());
                    });
            String carrier = text(p, "carrier").toUpperCase(Locale.ROOT);
            if (!patch.containsKey("carrier") && StringUtils.hasText(carrier)
                    && list(o.getAccounts()).stream().anyMatch(acc -> carrier.equalsIgnoreCase(acc.carrier()))) {
                patch.put("carrier", carrier);
            }
            String serviceId = text(p, "serviceId");
            list(o.getServices()).stream()
                    .filter(sv -> sv.id() != null && sv.id().toString().equals(serviceId))
                    .findFirst()
                    .ifPresent(sv -> patch.put("serviceId", sv.id()));
            String pkg = text(p, "packageChoice");
            if (StringUtils.hasText(pkg) && list(o.getPackages()).stream().anyMatch(pk -> pkg.equals(pk.code()))) {
                patch.put("packageChoice", pkg);
            }
            for (String k : FREE_SCALARS) {
                JsonNode v = p.get(k);
                if (v != null && v.isValueNode() && !v.isNull() && StringUtils.hasText(v.asText())) {
                    patch.put(k, v.isNumber() ? v.numberValue() : v.asText().trim());
                }
            }
            for (String side : List.of("sender", "recipient")) {
                Map<String, Object> addr = pickObject(p.get(side), ADDRESS_KEYS);
                if (!addr.isEmpty()) patch.put(side, addr);
            }
            JsonNode items = p.get("items");
            if (items != null && items.isArray() && !items.isEmpty()) {
                List<Map<String, Object>> rows = new ArrayList<>();
                for (JsonNode it : items) {
                    Map<String, Object> row = pickObject(it, ITEM_KEYS);
                    if (!row.isEmpty()) rows.add(row);
                    if (rows.size() >= 999) break;
                }
                if (!rows.isEmpty()) patch.put("items", rows);
            }
        }
        out.put("patch", patch);

        List<Map<String, String>> choices = new ArrayList<>();
        JsonNode cs = a == null ? null : a.get("choices");
        if (cs != null && cs.isArray()) {
            for (Iterator<JsonNode> it = cs.elements(); it.hasNext() && choices.size() < 12; ) {
                JsonNode c = it.next();
                String field = text(c, "field");
                String value = text(c, "value");
                String label = text(c, "label");
                if (StringUtils.hasText(label) && isOfferedChoice(field, value, o)) {
                    choices.add(Map.of("label", label, "field", field, "value", value));
                }
            }
        }
        out.put("choices", choices);

        // Review is only offered when the form itself reports no errors: the
        // model saying "ready" is not enough.
        boolean noErrors = snapshot.getErrors() == null || snapshot.getErrors().isEmpty();
        out.put("readyForReview", noErrors && patch.isEmpty() && "REVIEW".equals(out.get("step"))
                && a != null && a.path("readyForReview").asBoolean(false));
        return out;
    }

    private static boolean isOfferedChoice(String field, String value, Options o) {
        if (!StringUtils.hasText(value)) return false;
        return switch (field) {
            case "clientCode" -> list(o.getClients()).stream().anyMatch(c -> value.equals(c.code()));
            case "accountNumber" -> list(o.getAccounts()).stream().anyMatch(c -> value.equals(c.accountNumber()));
            case "carrier" -> list(o.getAccounts()).stream().anyMatch(c -> value.equalsIgnoreCase(c.carrier()));
            case "serviceId" -> list(o.getServices()).stream().anyMatch(c -> c.id() != null && value.equals(c.id().toString()));
            case "packageChoice" -> list(o.getPackages()).stream().anyMatch(c -> value.equals(c.code()));
            case "signatureOption" -> Set.of("NONE", "INDIRECT", "DIRECT", "ADULT").contains(value);
            case "weightUnit" -> Set.of("LB", "KG").contains(value);
            case "dimUnit" -> Set.of("IN", "CM").contains(value);
            default -> false;
        };
    }

    private static Map<String, Object> pickObject(JsonNode n, Set<String> allowed) {
        Map<String, Object> out = new LinkedHashMap<>();
        if (n == null || !n.isObject()) return out;
        n.fields().forEachRemaining(e -> {
            JsonNode v = e.getValue();
            if (!allowed.contains(e.getKey()) || v == null || v.isNull() || !v.isValueNode()) return;
            if (v.isBoolean()) out.put(e.getKey(), v.booleanValue());
            else if (v.isNumber()) out.put(e.getKey(), v.numberValue());
            else if (StringUtils.hasText(v.asText())) out.put(e.getKey(), v.asText().trim());
        });
        return out;
    }

    private static String text(JsonNode n, String field) {
        if (n == null) return "";
        JsonNode v = n.get(field);
        return v == null || v.isNull() || !v.isValueNode() ? "" : Objects.toString(v.asText(), "").trim();
    }

    private static <T> List<T> list(List<T> l) {
        return l == null ? List.of() : l;
    }
}
