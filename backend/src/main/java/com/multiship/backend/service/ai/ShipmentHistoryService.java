package com.multiship.backend.service.ai;

import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.multiship.backend.dto.PackageDetailDTO;
import com.multiship.backend.model.Order;
import com.multiship.backend.model.OrderTracking;
import com.multiship.backend.repository.OrderRepository;
import com.multiship.backend.service.TenantScopeEnforcer;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.data.domain.PageRequest;
import org.springframework.stereotype.Service;
import org.springframework.util.StringUtils;

import java.math.BigDecimal;
import java.math.RoundingMode;
import java.time.Clock;
import java.time.LocalDateTime;
import java.util.HashSet;
import java.util.Set;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;

import java.util.concurrent.ConcurrentHashMap;
import java.util.function.Function;
import java.util.stream.Collectors;

/**
 * What a client usually ships, counted from its recent label history, for
 * "Fill with AI" to offer as one-tap suggestions. Plain counting, no AI: the
 * numbers shown to the operator ("used 42×") are real.
 *
 * <p>Only orders whose label was actually generated count: the label record
 * (order_label_tracking) is the source of truth, and voided labels are skipped. From the last
 * {@value #WINDOW_DAYS} days, newest {@value #MAX_ORDERS} at most. The client
 * is clamped to the caller's tenant, so a tenant user only ever sees their
 * own history.
 */
@Slf4j
@Service
public class ShipmentHistoryService {

    static final int WINDOW_DAYS = 90;
    static final int MAX_ORDERS = 500;
    private static final long CACHE_MS = 5 * 60 * 1000L;
    private static final String ALL_CLIENTS = "*";

    /** One past shipment, reduced to what suggestions need. */
    record Past(String accountNumber, String serviceCode,
                Map<String, Object> shipFrom, Map<String, Object> shipTo,
                BigDecimal weight, String weightUnit,
                BigDecimal length, BigDecimal width, BigDecimal height, String dimUnit) { }

    private record Cached(long at, List<Past> rows) { }

    private final OrderRepository orders;
    private final TenantScopeEnforcer tenantScope;
    private final ObjectMapper objectMapper;
    private final Clock clock;
    private final Map<String, Cached> cache = new ConcurrentHashMap<>();

    @Autowired
    public ShipmentHistoryService(OrderRepository orders, TenantScopeEnforcer tenantScope, ObjectMapper objectMapper) {
        this(orders, tenantScope, objectMapper, Clock.systemDefaultZone());
    }

    ShipmentHistoryService(OrderRepository orders, TenantScopeEnforcer tenantScope, ObjectMapper objectMapper, Clock clock) {
        this.orders = orders;
        this.tenantScope = tenantScope;
        this.objectMapper = objectMapper;
        this.clock = clock;
    }

    /**
     * Suggestions for the given client (blank = the caller's own tenant, or
     * every client for a platform operator). When the recipient is already
     * known, also what was used the last time for that recipient.
     */
    public Map<String, Object> suggestions(String requestedClient, Map<String, Object> recipient) {
        String client = tenantScope.clampClientCode(StringUtils.hasText(requestedClient) ? requestedClient.trim() : null);
        List<Past> rows = history(StringUtils.hasText(client) ? client.trim() : ALL_CLIENTS);

        Map<String, Object> out = new LinkedHashMap<>();
        out.put("basedOnShipments", rows.size());
        out.put("windowDays", WINDOW_DAYS);
        if (rows.isEmpty()) return out;

        out.put("usualShipFrom", top(rows, p -> addressKey(p.shipFrom()), 1).stream()
                .map(e -> withCount(firstWith(rows, p -> addressKey(p.shipFrom()), e.getKey()).shipFrom(), e.getValue()))
                .findFirst().orElse(null));

        out.put("carrierServices", top(rows, p -> !StringUtils.hasText(p.accountNumber()) || !StringUtils.hasText(p.serviceCode())
                ? null : p.accountNumber() + "|" + p.serviceCode(), 3).stream()
                .map(e -> {
                    String[] k = e.getKey().split("\\|", -1);
                    Map<String, Object> m = new LinkedHashMap<>();
                    m.put("accountNumber", k[0]);
                    m.put("serviceCode", k[1]);
                    m.put("count", e.getValue());
                    return m;
                }).toList());

        out.put("packages", top(rows, ShipmentHistoryService::packageKey, 3).stream()
                .map(e -> withCount(packageOf(firstWith(rows, ShipmentHistoryService::packageKey, e.getKey())), e.getValue()))
                .toList());

        out.put("frequentRecipients", top(rows, p -> addressKey(p.shipTo()), 5).stream()
                .map(e -> withCount(firstWith(rows, p -> addressKey(p.shipTo()), e.getKey()).shipTo(), e.getValue()))
                .toList());

        String toKey = addressKey(recipient);
        if (toKey != null) {
            rows.stream().filter(p -> toKey.equals(addressKey(p.shipTo()))).findFirst().ifPresent(last -> {
                Map<String, Object> m = new LinkedHashMap<>();
                m.put("accountNumber", last.accountNumber());
                m.put("serviceCode", last.serviceCode());
                m.put("package", packageOf(last));
                out.put("lastForThisRecipient", m);
            });
        }
        return out;
    }

    private List<Past> history(String client) {
        long now = clock.millis();
        Cached c = cache.get(client);
        if (c != null && now - c.at() < CACHE_MS) return c.rows();
        LocalDateTime since = LocalDateTime.now(clock).minusDays(WINDOW_DAYS);
        PageRequest page = PageRequest.of(0, MAX_ORDERS);
        List<Object[]> found = ALL_CLIENTS.equals(client)
                ? orders.findRecentLabelled(since, page)
                : orders.findRecentLabelledForClient(client, since, page);
        List<Past> rows = new ArrayList<>(found.size());
        // A regenerated order has several label rows: count the order once, with its newest label.
        Set<Integer> seen = new HashSet<>();
        for (Object[] r : found) {
            Order o = (Order) r[0];
            if (seen.add(o.getOrderNo())) rows.add(toPast(o, (OrderTracking) r[1]));
        }
        cache.put(client, new Cached(now, List.copyOf(rows)));
        return rows;
    }

    private Past toPast(Order o, OrderTracking t) {
        PackageDetailDTO box = firstBox(o.getPackagesJson());
        Map<String, Object> from = address(o.getShipFromName(), o.getShipFromCompany(), o.getShipFromAddr1(),
                o.getShipFromAddr2(), o.getShipFromCity(), o.getShipFromState(), o.getShipFromZip(),
                o.getShipFromCountryCd(), o.getShipFromPhone());
        Map<String, Object> to = address(o.getShipName(), o.getShipAttn(), o.getShipAddr1(), o.getLocation(),
                o.getShiptoCity(), o.getShiptoState(), o.getShiptoZip(), o.getShiptoCountryCd(), o.getPhone());
        boolean multi = o.getPackageCount() != null && o.getPackageCount() > 1;
        BigDecimal weight = box != null && box.getWeight() != null ? box.getWeight() : (multi ? null : o.getWeight());
        return new Past(
                t == null ? null : t.getAccountNumber(),
                firstNonBlank(t == null ? null : t.getShipViaCd(), o.getShipviaCd()),
                from, to,
                weight, firstNonBlank(box == null ? null : box.getWeightUnit(), o.getWeightUnit(), "LB").toUpperCase(Locale.ROOT),
                box == null ? null : box.getLength(), box == null ? null : box.getWidth(),
                box == null ? null : box.getHeight(), box == null ? null : box.getDimUnit());
    }

    private PackageDetailDTO firstBox(String json) {
        if (!StringUtils.hasText(json)) return null;
        try {
            List<PackageDetailDTO> boxes = objectMapper.readValue(json, new TypeReference<List<PackageDetailDTO>>() { });
            return boxes == null || boxes.isEmpty() ? null : boxes.get(0);
        } catch (Exception ex) {
            return null;
        }
    }

    private static Map<String, Object> address(String name, String company, String line1, String line2,
                                               String city, String state, String zip, String country, String phone) {
        if (!StringUtils.hasText(line1) || !StringUtils.hasText(zip) && !StringUtils.hasText(city)) return null;
        Map<String, Object> a = new LinkedHashMap<>();
        put(a, "name", name);
        put(a, "company", company);
        put(a, "addressLine1", line1);
        put(a, "addressLine2", line2);
        put(a, "city", city);
        put(a, "state", state);
        put(a, "postalCode", zip);
        put(a, "countryCode", country);
        put(a, "phone", phone);
        return a;
    }

    /** Same person at the same place: name (or company) + line 1 + postal code, case and spacing ignored. */
    static String addressKey(Map<String, Object> a) {
        if (a == null) return null;
        String who = norm(a.get("name"));
        if (who.isEmpty()) who = norm(a.get("company"));
        String line1 = norm(a.get("addressLine1"));
        String zip = norm(a.get("postalCode"));
        if (who.isEmpty() || line1.isEmpty()) return null;
        return who + "|" + line1 + "|" + zip;
    }

    /** Weight to two decimals + dimensions to whole units, so 2 and 2.001 lb count as the same box. */
    static String packageKey(Past p) {
        if (p.weight() == null || p.weight().signum() <= 0) return null;
        return round(p.weight(), 2) + p.weightUnit() + "|" + round(p.length(), 0) + "x" + round(p.width(), 0)
                + "x" + round(p.height(), 0) + nz(p.dimUnit());
    }

    private static Map<String, Object> packageOf(Past p) {
        if (p == null || p.weight() == null) return null;
        Map<String, Object> m = new LinkedHashMap<>();
        m.put("weight", new BigDecimal(round(p.weight(), 2)));
        m.put("weightUnit", p.weightUnit());
        if (p.length() != null && p.width() != null && p.height() != null) {
            m.put("length", new BigDecimal(round(p.length(), 0)));
            m.put("width", new BigDecimal(round(p.width(), 0)));
            m.put("height", new BigDecimal(round(p.height(), 0)));
            m.put("dimUnit", firstNonBlank(p.dimUnit(), "IN").toUpperCase(Locale.ROOT));
        }
        return m;
    }

    private static List<Map.Entry<String, Long>> top(List<Past> rows, Function<Past, String> key, int n) {
        Map<String, Long> counts = new LinkedHashMap<>();
        for (Past p : rows) {
            String k = key.apply(p);
            if (k != null) counts.merge(k, 1L, Long::sum);
        }
        // Ties keep first-seen order, i.e. the most recently used wins.
        return counts.entrySet().stream()
                .sorted(Map.Entry.<String, Long>comparingByValue(Comparator.reverseOrder()))
                .limit(n).toList();
    }

    private static Past firstWith(List<Past> rows, Function<Past, String> key, String value) {
        return rows.stream().filter(p -> value.equals(key.apply(p))).findFirst().orElse(null);
    }

    private static Map<String, Object> withCount(Map<String, Object> m, long count) {
        if (m == null) return null;
        Map<String, Object> out = new LinkedHashMap<>(m);
        out.put("count", count);
        return out;
    }

    private static String round(BigDecimal v, int scale) {
        return v == null ? "" : v.setScale(scale, RoundingMode.HALF_UP).stripTrailingZeros().toPlainString();
    }

    private static void put(Map<String, Object> m, String k, String v) {
        if (StringUtils.hasText(v)) m.put(k, v.trim());
    }

    private static String norm(Object v) {
        return v == null ? "" : v.toString().trim().toLowerCase(Locale.ROOT).replaceAll("\\s+", " ");
    }

    private static String nz(String s) {
        return s == null ? "" : s;
    }

    private static String firstNonBlank(String... vals) {
        for (String v : vals) if (StringUtils.hasText(v)) return v.trim();
        return null;
    }
}
