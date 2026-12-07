package com.multiship.backend.service.ai;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.multiship.backend.dto.ai.FormAssistRequest;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import java.util.List;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

/** The model may only fill allowed fields with offered choices, and can never declare review-ready on its own. */
class FormAssistServiceTest {

    private final ObjectMapper om = new ObjectMapper();
    private OpenAiClient openAi;
    private FormAssistService svc;

    @BeforeEach
    void setUp() {
        openAi = mock(OpenAiClient.class);
        svc = new FormAssistService(openAi, om);
    }

    private FormAssistRequest req(Map<String, String> errors) {
        FormAssistRequest.Options o = new FormAssistRequest.Options();
        o.setClients(List.of(new FormAssistRequest.ClientOption("ACME", "Acme")));
        o.setAccounts(List.of(new FormAssistRequest.AccountOption("FEDEX", "123456", "Main", true)));
        o.setServices(List.of(new FormAssistRequest.ServiceOption(7L, "FEDEX", "Priority Overnight", "DOMESTIC")));
        o.setPackages(List.of(new FormAssistRequest.PackageOption("CUSTOM", "Your own box", null)));
        FormAssistRequest.Snapshot s = new FormAssistRequest.Snapshot();
        s.setValues(Map.of());
        s.setErrors(errors);
        s.setOptions(o);
        FormAssistRequest r = new FormAssistRequest();
        r.setMessage("hi");
        r.setSnapshot(s);
        return r;
    }

    private Map<String, Object> run(String json, Map<String, String> errors) throws Exception {
        JsonNode node = om.readTree(json);
        when(openAi.completeJson(anyString(), anyString(), eq("form-assist"))).thenReturn(node);
        return svc.turn(req(errors));
    }

    @Test
    @SuppressWarnings("unchecked")
    void keepsOfferedValuesAndDropsInventedOnes() throws Exception {
        Map<String, Object> out = run("""
            {"reply":"ok","step":"ACCOUNT","patch":{
              "accountNumber":"999999","serviceId":99,"clientCode":"NOPE","orderNo":5,
              "weight":2.5,"weightUnit":"KG",
              "recipient":{"name":"Jo","city":"Austin","password":"x","nested":{"a":1}}},
             "choices":[{"label":"Main","field":"accountNumber","value":"123456"},
                        {"label":"Fake","field":"accountNumber","value":"000"}]}
            """, Map.of("recipient.phone", "Required"));
        Map<String, Object> patch = (Map<String, Object>) out.get("patch");
        assertFalse(patch.containsKey("accountNumber"));
        assertFalse(patch.containsKey("serviceId"));
        assertFalse(patch.containsKey("clientCode"));
        assertFalse(patch.containsKey("orderNo"));
        assertEquals(2.5, ((Number) patch.get("weight")).doubleValue());
        assertEquals(Map.of("name", "Jo", "city", "Austin"), patch.get("recipient"));
        assertEquals(1, ((List<?>) out.get("choices")).size());
    }

    @Test
    @SuppressWarnings("unchecked")
    void offeredAccountAlsoSetsItsCarrier() throws Exception {
        Map<String, Object> out = run("""
            {"reply":"ok","step":"SERVICE","patch":{"accountNumber":"123456","serviceId":"7"}}
            """, Map.of());
        Map<String, Object> patch = (Map<String, Object>) out.get("patch");
        assertEquals("FEDEX", patch.get("carrier"));
        assertEquals(7L, patch.get("serviceId"));
    }

    @Test
    void notReadyWhileFormHasErrors() throws Exception {
        Map<String, Object> out = run("""
            {"reply":"done","step":"REVIEW","patch":{},"readyForReview":true}
            """, Map.of("weight", "Required"));
        assertFalse((Boolean) out.get("readyForReview"));
    }

    @Test
    void readyOnlyAtReviewWithCleanForm() throws Exception {
        Map<String, Object> out = run("""
            {"reply":"done","step":"REVIEW","patch":{},"readyForReview":true}
            """, Map.of());
        assertTrue((Boolean) out.get("readyForReview"));
    }

    @Test
    void unknownStepFallsBack() throws Exception {
        Map<String, Object> out = run("{\"reply\":\"x\",\"step\":\"SUBMIT\"}", Map.of());
        assertEquals("SHIPMENT", out.get("step"));
    }
}
