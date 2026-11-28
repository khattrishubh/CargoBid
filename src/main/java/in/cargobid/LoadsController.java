package in.cargobid;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.Authentication;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.*;
import java.util.List;
import java.util.Map;

@RestController
@RequestMapping("/api/loads")
class LoadsController {
    private final StateStore store;
    private final StateNormalizer normalizer;
    LoadsController(StateStore store, StateNormalizer normalizer) { this.store=store; this.normalizer=normalizer; }

    @GetMapping Map<String,ArrayNode> list(@RequestParam(required=false) String shipperId, @RequestParam(required=false) String status) {
        var result=Json.array(); var snapshot=store.read();
        if (snapshot!=null) for (var raw : snapshot.data().path("loads")) {
            var load=normalizer.load(raw);
            if ((shipperId==null || shipperId.equals(Json.text(load,"shipperId"))) && (status==null || status.equals(Json.text(load,"status")))) result.add(load);
        }
        return Map.of("loads",result);
    }

    @GetMapping("/{id}") Map<String,ObjectNode> get(@PathVariable String id) {
        var snapshot=store.read();
        if (snapshot!=null) for (var raw : snapshot.data().path("loads")) {
            if (id.equals(Json.text(raw,"id"))) return Map.of("load",normalizer.load(raw));
        }
        throw new ApiException(404,"Load not found.");
    }

    @PostMapping @Transactional ResponseEntity<?> post(@RequestBody JsonNode body, Authentication auth) {
        if (auth.getAuthorities().stream().noneMatch(a -> a.getAuthority().equals("ROLE_shipper"))) throw new ApiException(403,"Only signed-in shippers can post loads.");
        String user=auth.getName();
        if (body.hasNonNull("shipperId") && !user.equals(Json.text(body,"shipperId"))) throw new ApiException(403,"Cannot post loads for another shipper.");
        String from=Json.first(body.path("origin").path("city"),body.path("originCity"));
        String to=Json.first(body.path("destination").path("city"),body.path("destinationCity"));
        if (from.isEmpty()) throw new ApiException(400,"Pickup city is required.");
        if (to.isEmpty()) throw new ApiException(400,"Delivery city is required.");
        if (from.equalsIgnoreCase(to)) throw new ApiException(400,"Pickup and delivery locations must be different.");
        String material=Json.first(body.path("material").path("name"),body.path("materialName"),body.path("matName"));
        if (material.isEmpty()) throw new ApiException(400,"Material name is required.");
        double weight=Json.number(body.path("material").path("weightTons"),Json.number(body.path("weightTons"),Json.number(body.path("tons"),0)));
        if (weight<=0) throw new ApiException(400,"Weight must be greater than zero.");
        String type=Json.first(body.path("need").path("truckType"),body.path("truckType"));
        if (type.isEmpty()) throw new ApiException(400,"Truck type is required.");
        long now=System.currentTimeMillis();
        var input=Json.obj(body); input.put("id","pending").put("shipperId",user).put("createdAt",now).put("status","open");
        input.put("bidCloseAt",now+(long)(Json.number(body.path("bidWindowHrs"),6)*3600000));
        var load=normalizer.load(input);
        store.lock(); var snapshot=store.read();
        var state=snapshot==null?normalizer.empty():normalizer.normalize(snapshot.data());
        for (var existing : state.path("loads")) {
            if (user.equals(Json.text(existing,"shipperId")) && from.equalsIgnoreCase(Json.text(existing.path("origin"),"city")) && to.equalsIgnoreCase(Json.text(existing.path("destination"),"city")) && material.equalsIgnoreCase(Json.text(existing.path("material"),"name")) && Math.abs(existing.path("pickup").path("from").asLong()-load.path("pickup").path("from").asLong())<60000 && now-existing.path("createdAt").asLong()<30000) {
                return ResponseEntity.ok(Map.of("ok",true,"load",existing,"revision",snapshot.revision(),"duplicate",true));
            }
        }
        var seq=(ObjectNode)state.path("seq");
        long number=seq.path("load").asLong()+1; seq.put("load",number); load.put("id","LD-"+number);
        var notified=match(state,load); load.set("notified",notified);
        var notifications=(ArrayNode)state.path("notifs");
        for (var target : notified) {
            long n=seq.path("notif").asLong()+1; seq.put("notif",n);
            notifications.add(Json.object().put("id","N-"+n).put("userId",target.asText()).put("targetId",load.path("id").asText())
                .put("type","load_posted").put("kind","new-load").put("title","New load: "+from+" → "+to).put("body",weight+"t "+material+" · "+type)
                .put("href","transporter/load.html?id="+load.path("id").asText()).put("channel","app").put("at",now).put("read",false));
        }
        trim(notifications,400);
        var events=(ArrayNode)state.path("events");
        events.add(Json.object().put("kind","load").put("text",load.path("id").asText()+" posted · "+from+" → "+to+" · notified "+notified.size()).put("at",now)); trim(events,120);
        ((ArrayNode)state.path("loads")).add(load);
        for (var shipper : state.path("shippers")) if (user.equals(Json.text(shipper,"userId"))) ((ObjectNode)shipper).put("loadsPosted",shipper.path("loadsPosted").asInt()+1);
        return ResponseEntity.status(201).body(Map.of("ok",true,"load",load,"revision",store.save(state,user)));
    }

    private void trim(ArrayNode array, int size) { while (array.size()>size) array.remove(0); }

    private ArrayNode match(ObjectNode state, ObjectNode load) {
        var notified=Json.array();
        String type=Json.text(load.path("need"),"truckType");
        var compatible=switch(type) { case "open" -> List.of("open","trailer"); case "container" -> List.of("container","reefer"); default -> List.of(type); };
        double weight=load.path("material").path("weightTons").asDouble();
        for (var transporter : state.path("transporters")) {
            String id=Json.text(transporter,"userId"); if (id.isEmpty()) continue;
            String city=Json.first(transporter.path("currentCity"),transporter.path("homeBase"));
            if (city.isEmpty()) for (var user : state.path("users")) if (id.equals(Json.text(user,"id"))) city=Json.text(user,"city");
            if (city.isEmpty()) city="Jaipur";
            var coords=StateNormalizer.CITIES.path(city);
            boolean nearby=city.equalsIgnoreCase(Json.text(load.path("origin"),"city")) || (!coords.isMissingNode() && StateNormalizer.distance(coords,load.path("origin"))<=Json.number(transporter.path("radiusKm"),400));
            if (!nearby) continue;
            int trucks=0; boolean capable=false;
            for (var truck : state.path("trucks")) if (id.equals(Json.first(truck.path("transporterId"),truck.path("ownerId")))) {
                trucks++;
                if (compatible.contains(Json.text(truck,"type")) && Json.number(truck.path("capacityTons"),Json.number(truck.path("capacity"),0))>=weight) capable=true;
            }
            if (capable || trucks==0) notified.add(id);
        }
        return notified;
    }
}
