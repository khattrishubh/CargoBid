package in.cargobid;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import org.springframework.stereotype.Component;
import java.util.List;
import java.util.Map;
import java.util.regex.Pattern;

@Component
class StateNormalizer {
    static final List<String> COLLECTIONS = List.of("users", "shippers", "transporters", "trucks", "loads", "bids", "threads", "messages", "trips", "reviews", "notifs", "events", "disputes");
    static final Map<String, Integer> COUNTERS = Map.of("load",1040,"bid",8800,"trip",200,"thread",500,"msg",9000,"review",700,"notif",4000,"truck",300,"dispute",100,"user",100);
    static final Map<String, String> COUNTER_COLLECTIONS = Map.of("load","loads","bid","bids","trip","trips","thread","threads","msg","messages","review","reviews","notif","notifs","truck","trucks","dispute","disputes","user","users");
    static final JsonNode CITIES = Json.resource("cities.json");
    private static final Pattern LAST_NUMBER = Pattern.compile("(\\d+)(?!.*\\d)");

    ObjectNode normalize(JsonNode raw) {
        if (raw == null || !raw.isObject()) throw new ApiException(400, "State must be an object.");
        var out = Json.object().put("v", 1);
        var clock = Json.object();
        double timestamp = Json.number(raw.path("clock").isNumber() ? raw.path("clock") : raw.path("clock").path("t"), System.currentTimeMillis());
        clock.put("t", Math.round(timestamp > 0 ? timestamp : System.currentTimeMillis()));
        double speed = Json.number(raw.path("clock").path("speed"), 1);
        clock.put("speed", speed >= 0 && speed <= 60 ? speed : 1);
        out.set("clock", clock);
        for (String collection : COLLECTIONS) {
            var records = Json.array();
            if (raw.path(collection).isArray()) for (var record : raw.path(collection)) {
                if (!record.isObject()) continue;
                if (collection.equals("loads")) {
                    if (!Json.text(record, "id").isEmpty()) records.add(load(record));
                } else records.add(record.deepCopy());
            }
            out.set(collection, records);
        }
        for (var record : out.path("trucks")) {
            var truck = (ObjectNode) record;
            alias(truck,"ownerId","transporterId"); alias(truck,"regNo","vehicleNumber"); alias(truck,"capacityTons","capacity");
            if (!truck.hasNonNull("type")) truck.put("type","open");
            if (!truck.hasNonNull("status")) truck.put("status","idle");
            if (!truck.hasNonNull("currentCity") && truck.has("city")) truck.set("currentCity",truck.get("city"));
        }
        var seq = Json.obj(raw.path("seq"));
        COUNTERS.forEach((key, minimum) -> {
            long max = Math.max(minimum, maxId(out.path(COUNTER_COLLECTIONS.get(key))));
            if (key.equals("bid")) for (var load : out.path("loads")) max = Math.max(max, maxId(load.path("bids")));
            if (key.equals("msg")) for (var thread : out.path("threads")) max = Math.max(max, maxId(thread.path("messages")));
            seq.put(key, Math.max(max, (long) Json.number(seq.path(key), minimum)));
        });
        out.set("seq", seq);
        var session = Json.object();
        String userId = Json.text(raw.path("session"), "userId");
        if (userId.isEmpty()) session.putNull("userId"); else session.put("userId", userId);
        out.set("session",session);
        for (var user : out.path("users")) {
            if (!user.path("id").isTextual() || !List.of("shipper","transporter","admin").contains(Json.text(user,"role"))) throw new ApiException(400,"State contains an invalid user.");
        }
        if (out.toString().length() > 8 * 1024 * 1024) throw new ApiException(413,"State exceeds the 8 MB limit.");
        return out;
    }

    ObjectNode empty() { return normalize(Json.object()); }

    private void alias(ObjectNode node, String a, String b) {
        if (!node.hasNonNull(a) && node.hasNonNull(b)) node.set(a,node.get(b));
        if (!node.hasNonNull(b) && node.hasNonNull(a)) node.set(b,node.get(a));
    }

    private long maxId(JsonNode records) {
        long max = 0;
        if (records.isArray()) for (var record : records) {
            String id = Json.first(record.path("id"),record.path("_id"),record.path("userId"));
            var matcher = LAST_NUMBER.matcher(id);
            if (matcher.find()) try { max = Math.max(max,Long.parseLong(matcher.group(1))); } catch (NumberFormatException ignored) { }
        }
        return max;
    }

    ObjectNode place(JsonNode raw, boolean origin) {
        String key = origin ? "origin" : "destination";
        var nested = raw.path(key);
        String city = Json.first(nested.path("city"),raw.path(key + "City"),raw.path(origin ? "from" : "to"),raw.path("route").path(origin ? "from" : "to"),nested.isTextual() ? nested : Json.object().path("missing"));
        if (city.isEmpty()) city = origin ? "Jaipur" : "Delhi";
        var info = CITIES.path(city);
        var place = Json.object().put("city",city);
        place.put("state",Json.first(nested.path("state"),raw.path(key+"State"),info.path("state")));
        place.put("address",Json.first(nested.path("address"),raw.path(key+"Address"),raw.path(origin ? "originAddr" : "destAddr"),raw.path(origin ? "pickupAddress" : "dropAddress")));
        place.put("pincode",Json.first(nested.path("pincode"),raw.path(key+"Pincode"),raw.path(origin ? "originPin" : "destPin")));
        place.put("lat",Json.number(nested.path("lat"),Json.number(raw.path(key+"Lat"),info.path("lat").asDouble())));
        place.put("lng",Json.number(nested.path("lng"),Json.number(raw.path(key+"Lng"),info.path("lng").asDouble())));
        return place;
    }

    ObjectNode load(JsonNode raw) {
        long now = System.currentTimeMillis();
        var out = Json.object();
        out.put("id",Json.text(raw,"id"));
        out.put("shipperId",Json.first(raw.path("shipperId"),Json.MAPPER.valueToTree("U-S01")));
        var origin = place(raw,true); var destination = place(raw,false);
        out.set("origin",origin); out.set("destination",destination);
        out.set("route",Json.object().put("from",Json.text(origin,"city")).put("to",Json.text(destination,"city")));
        var material = Json.obj(raw.path("material"));
        String name = Json.first(material.path("name"),raw.path("material").isTextual()?raw.path("material"):raw.path("materialName"),raw.path("matName"),raw.path("title"));
        material.put("name",name.isEmpty()?"General freight":name);
        String category = Json.first(material.path("category"),raw.path("category"),raw.path("matCat"));
        material.put("category",category.isEmpty()?"General freight":category);
        double weight = Json.number(material.path("weightTons"),Json.number(raw.path("weightTons"),Json.number(raw.path("tons"),1)));
        material.put("weightTons",weight > 0 ? weight : 1);
        material.put("dims",Json.first(material.path("dims"),raw.path("dims")));
        if (!material.path("flags").isObject()) material.set("flags",Json.obj(raw.path("flags")));
        out.set("material",material);
        String title = Json.text(raw,"title"); out.put("title",title.isEmpty()?material.path("name").asText():title);
        var need = Json.obj(raw.path("need"));
        String type = Json.first(need.path("truckType"),raw.path("truckType"),raw.path("need").isTextual()?raw.path("need"):Json.object().path("missing")).toLowerCase();
        need.put("truckType",List.of("open","container","reefer","trailer","tipper").contains(type)?type:"open");
        need.put("minCapacityTons",Json.number(need.path("minCapacityTons"),Json.number(raw.path("minCap"),weight)));
        if (!need.hasNonNull("bodyFt")) need.set("bodyFt",raw.hasNonNull("bodyFt")?raw.get("bodyFt"):Json.MAPPER.nullNode());
        need.put("count",Math.max(1,(int)Json.number(need.path("count"),Json.number(raw.path("count"),1)))); out.set("need",need);
        var pickup = Json.obj(raw.path("pickup"));
        double from = Json.number(pickup.path("from"),Json.number(raw.path("pickFrom"),Json.number(raw.path("pickupFrom"),Json.number(raw.path("createdAt"),now+7200000))));
        if (from <= 0) from = now+7200000;
        double to = Json.number(pickup.path("to"),Json.number(raw.path("pickTo"),Json.number(raw.path("pickupTo"),from+14400000)));
        pickup.put("from",(long)from); pickup.put("to",(long)Math.max(from,to));
        pickup.put("flexible",pickup.path("flexible").asBoolean(raw.path("flexible").asBoolean()));
        pickup.put("flexDays",Json.number(pickup.path("flexDays"),Json.number(raw.path("flexDays"),0))); out.set("pickup",pickup);
        long created = (long)Json.number(raw.path("createdAt"),Json.number(raw.path("postedAt"),now));
        out.put("createdAt",created); out.put("postedAt",created);
        out.put("bidCloseAt",(long)Json.number(raw.path("bidCloseAt"),created+21600000));
        for (String field : List.of("deliverBy","ceiling","targetPrice","awardedBidId")) out.set(field,raw.hasNonNull(field)?raw.get(field):Json.MAPPER.nullNode());
        String status = Json.text(raw,"status");
        out.put("status",List.of("open","closed","awarded","in-transit","delivered","cancelled").contains(status)?status:"open");
        out.put("mode",Json.text(raw,"mode").equals("blind")?"blind":"open");
        out.put("views",Math.max(0,raw.path("views").asInt()));
        out.set("notified",raw.path("notified").isArray()?raw.path("notified").deepCopy():Json.array());
        double distance = Json.number(raw.path("distanceKm"),0);
        out.put("distanceKm",distance>0?distance:Math.round(distance(origin,destination)*1.22));
        return out;
    }

    static double distance(JsonNode a, JsonNode b) {
        double lat1 = Math.toRadians(a.path("lat").asDouble());
        double lat2 = Math.toRadians(b.path("lat").asDouble());
        double dlat = lat2-lat1;
        double dlng = Math.toRadians(b.path("lng").asDouble()-a.path("lng").asDouble());
        double h = Math.pow(Math.sin(dlat/2),2)+Math.cos(lat1)*Math.cos(lat2)*Math.pow(Math.sin(dlng/2),2);
        return 6371*2*Math.asin(Math.min(1,Math.sqrt(h)));
    }
}
