package in.cargobid;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

final class Json {
    static final ObjectMapper MAPPER = new ObjectMapper();
    static ObjectNode object() { return MAPPER.createObjectNode(); }
    static ArrayNode array() { return MAPPER.createArrayNode(); }
    static JsonNode read(String value) {
        try { return MAPPER.readTree(value); }
        catch (Exception e) { throw new IllegalArgumentException("Invalid JSON.", e); }
    }
    static JsonNode resource(String name) {
        try (var stream = Json.class.getResourceAsStream("/" + name)) {
            return MAPPER.readTree(stream);
        } catch (Exception e) { throw new IllegalStateException(e); }
    }
    static String text(JsonNode node, String key) { return node.path(key).asText("").trim(); }
    static String first(JsonNode... values) {
        for (var value : values) if (!value.isMissingNode() && !value.isNull() && !value.asText("").isBlank()) return value.asText().trim();
        return "";
    }
    static double number(JsonNode value, double fallback) {
        try {
            double result = Double.parseDouble(value.asText());
            return Double.isFinite(result) ? result : fallback;
        } catch (NumberFormatException e) { return fallback; }
    }
    static ObjectNode obj(JsonNode node) { return node instanceof ObjectNode o ? o.deepCopy() : object(); }
}
