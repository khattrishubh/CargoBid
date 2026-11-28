package in.cargobid;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import org.springframework.security.core.Authentication;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.*;
import java.util.Map;

@RestController
@RequestMapping("/api/state")
class StateController {
    private final StateStore store;
    private final StateNormalizer normalizer;
    private final Users users;
    StateController(StateStore store, StateNormalizer normalizer, Users users) {
        this.store=store; this.normalizer=normalizer; this.users=users;
    }

    @GetMapping Map<String,Object> get() {
        var snapshot=store.read();
        if (snapshot==null) throw new ApiException(404,"No saved application data.");
        var data=normalizer.normalize(snapshot.data());
        boolean sessionExists=false;
        for (var raw : data.path("users")) {
            var user=(ObjectNode)raw;
            String id=Json.text(user,"id");
            if (id.equals(Json.text(data.path("session"),"userId"))) sessionExists=true;
            if (Json.text(user,"name").isEmpty()) {
                var account=users.find(id);
                if (account!=null) user.setAll(account.profile());
                user.put("avatarSeed",id);
            }
        }
        if (!sessionExists) ((ObjectNode)data.path("session")).putNull("userId");
        return Map.of("revision",snapshot.revision(),"data",data);
    }

    @PutMapping @Transactional Map<String,Long> put(@RequestBody JsonNode body, Authentication auth) {
        var data=normalizer.normalize(body.get("data"));
        store.lock();
        var current=store.read();
        JsonNode expected=body.path("revision");
        if (current!=null && expected.isIntegralNumber() && current.revision()!=expected.asLong()) throw new ApiException(409,"Application data changed in another session. Reload before saving.",current.revision());
        return Map.of("revision",store.save(data,auth.getName()));
    }

    @PostMapping("/reset") @Transactional Map<String,Object> reset(Authentication auth) {
        store.lock();
        var current=store.read();
        if (current!=null) store.backup(current,auth.getName());
        var data=normalizer.empty();
        return Map.of("ok",true,"revision",store.save(data,auth.getName()),"data",data);
    }
}
