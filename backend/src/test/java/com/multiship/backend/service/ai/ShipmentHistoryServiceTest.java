package com.multiship.backend.service.ai;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.multiship.backend.model.Order;
import com.multiship.backend.model.OrderTracking;
import com.multiship.backend.repository.OrderRepository;
import com.multiship.backend.service.TenantScopeEnforcer;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import java.math.BigDecimal;
import java.time.Clock;
import java.time.Instant;
import java.time.LocalDateTime;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

class ShipmentHistoryServiceTest {

    private OrderRepository orders;
    private TenantScopeEnforcer scope;
    private ShipmentHistoryService svc;
    private final Clock clock = Clock.fixed(Instant.parse("2026-12-07T10:00:00Z"), ZoneOffset.UTC);

    @BeforeEach
    void setUp() {
        orders = mock(OrderRepository.class);
        scope = mock(TenantScopeEnforcer.class);
        when(scope.clampClientCode(any())).thenAnswer(i -> i.getArgument(0) == null ? "ACME" : i.getArgument(0));
        svc = new ShipmentHistoryService(orders, scope, new ObjectMapper(), clock);
    }

    private static Order order(int no, String toName, String svcCode, String weight, String json) {
        Order o = new Order();
        o.setOrderNo(no);
        o.setShipName(toName);
        o.setShipAddr1("1 Main St");
        o.setShiptoCity("Austin");
        o.setShiptoZip("78701");
        o.setShiptoCountryCd("US");
        o.setShipFromName("Warehouse");
        o.setShipFromAddr1("9 Dock Rd");
        o.setShipFromZip("10001");
        o.setShipviaCd(svcCode);
        o.setWeight(new BigDecimal(weight));
        o.setWeightUnit("LB");
        o.setPackagesJson(json);
        return o;
    }

    private static Object[] row(Order o, String acct, String svc) {
        OrderTracking t = new OrderTracking();
        t.setOrderNo(o.getOrderNo());
        t.setAccountNumber(acct);
        t.setShipViaCd(svc);
        return new Object[] { o, t };
    }

    @Test
    @SuppressWarnings("unchecked")
    void countsTheUsualChoicesAndLastForRecipient() {
        String box = "[{\"weight\":2.04,\"weightUnit\":\"LB\",\"length\":10,\"width\":8,\"height\":4,\"dimUnit\":\"IN\"}]";
        Order newest = order(3, "Jane Doe", null, "2", box);
        when(orders.findRecentLabelledForClient(eq("ACME"), eq(LocalDateTime.of(2026, 9, 8, 10, 0)), any())).thenReturn(List.of(
                row(newest, "111", "GROUND"),
                row(order(2, "Bob", "PRIORITY", "5", null), "222", "PRIORITY"),
                // A regenerated order: its older label row must not count twice.
                row(newest, "111", "GROUND"),
                row(order(1, "jane  doe", "GROUND", "2", box), "111", "GROUND")));

        Map<String, Object> s = svc.suggestions(null, Map.of("name", "Jane Doe", "addressLine1", "1 main st", "postalCode", "78701"));

        assertEquals(3, s.get("basedOnShipments"));
        List<Map<String, Object>> cs = (List<Map<String, Object>>) s.get("carrierServices");
        assertEquals(Map.of("accountNumber", "111", "serviceCode", "GROUND", "count", 2L), cs.get(0));
        Map<String, Object> pkg = ((List<Map<String, Object>>) s.get("packages")).get(0);
        assertEquals(new BigDecimal("2.04"), pkg.get("weight"));
        assertEquals(2L, pkg.get("count"));
        assertEquals(2L, ((List<Map<String, Object>>) s.get("frequentRecipients")).get(0).get("count"));
        assertEquals(3L, ((Map<String, Object>) s.get("usualShipFrom")).get("count"));
        assertEquals("GROUND", ((Map<String, Object>) s.get("lastForThisRecipient")).get("serviceCode"));
    }

    /** Two constructors: Spring must pick the @Autowired one (a missing marker failed app startup). */
    @Test
    void springCanCreateTheBean() {
        new org.springframework.boot.test.context.runner.ApplicationContextRunner()
                .withBean(OrderRepository.class, () -> orders)
                .withBean(TenantScopeEnforcer.class, () -> scope)
                .withBean(ObjectMapper.class, ObjectMapper::new)
                .withBean(ShipmentHistoryService.class)
                .run(ctx -> org.assertj.core.api.Assertions.assertThat(ctx)
                        .hasNotFailed().hasSingleBean(ShipmentHistoryService.class));
    }

    @Test
    void clampsToTheCallersTenant() {
        when(scope.clampClientCode("OTHER")).thenThrow(new org.springframework.security.access.AccessDeniedException("no"));
        assertThrows(org.springframework.security.access.AccessDeniedException.class, () -> svc.suggestions("OTHER", null));
        verify(orders, never()).findRecentLabelledForClient(any(), any(), any());
    }

    @Test
    void cachesPerClientAndHandlesEmptyHistory() {
        when(orders.findRecentLabelledForClient(eq("ACME"), any(), any())).thenReturn(List.of());
        Map<String, Object> s = svc.suggestions("ACME", null);
        svc.suggestions("ACME", null);
        assertEquals(0, s.get("basedOnShipments"));
        assertNull(s.get("carrierServices"));
        verify(orders, times(1)).findRecentLabelledForClient(eq("ACME"), any(), any());
    }
}
