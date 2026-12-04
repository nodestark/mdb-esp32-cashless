package xyz.vmflow.target;

import android.annotation.SuppressLint;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.util.Base64;
import android.util.Log;

import com.polidea.rxandroidble3.RxBleClient;
import com.polidea.rxandroidble3.RxBleConnection;
import com.polidea.rxandroidble3.RxBleDevice;
import com.polidea.rxandroidble3.scan.ScanFilter;
import com.polidea.rxandroidble3.scan.ScanSettings;

import org.json.JSONObject;

import java.util.Map;
import java.util.TreeMap;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

import io.reactivex.rxjava3.core.Observable;
import io.reactivex.rxjava3.disposables.Disposable;
import okhttp3.MediaType;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.RequestBody;
import okhttp3.Response;
import xyz.vmflow.BuildConfig;

/**
 * Debug-only adb command bridge. Lets scripts / AI agents drive the same BLE + Supabase flows the
 * UI uses, without tapping the screen. Every result is one JSON line on logcat tag VMFLOW_ADB.
 *
 *   adb shell am broadcast -n xyz.vmflow.target/xyz.vmflow.target.AdbBridge -a xyz.vmflow.target.ADB \
 *       --es cmd session --es sub 323 [--es mode approve|deny|ignore]
 *
 * cmds: status | scan [secs] | session sub [mode] | cancel | write hex | disconnect |
 *       send_credit sub amount | sales [limit] | refresh | set_auth b64json
 */
public class AdbBridge extends BroadcastReceiver {

    private static final String TAG = "VMFLOW_ADB";
    private static final UUID CHR = UUID.fromString("c9af9c76-46de-11ed-b878-0242ac120002");

    private static final byte CMD_BEGIN_SESSION = 0x02;
    private static final byte CMD_CANCEL_SESSION = 0x04;

    private static final ExecutorService EXEC = Executors.newSingleThreadExecutor();
    private static final OkHttpClient HTTP = new OkHttpClient.Builder()
            .callTimeout(20, TimeUnit.SECONDS).build();

    private static RxBleClient client;
    private static Disposable conn;
    private static RxBleConnection link;
    private static String mode = "approve";
    private static String sessionSub;

    @Override
    public void onReceive(Context ctx, Intent intent) {
        final Context app = ctx.getApplicationContext();
        final String cmd = intent.getStringExtra("cmd");
        final Intent in = intent;
        EXEC.execute(() -> {
            try {
                handle(app, cmd == null ? "status" : cmd, in);
            } catch (Exception e) {
                emit("error", "cmd", cmd, "message", String.valueOf(e));
            }
        });
    }

    // ---- output ---------------------------------------------------------------------------

    private static void emit(String evt, Object... kv) {
        try {
            JSONObject o = new JSONObject();
            o.put("evt", evt);
            o.put("t", System.currentTimeMillis());
            for (int i = 0; i + 1 < kv.length; i += 2) o.put(String.valueOf(kv[i]), kv[i + 1]);
            Log.i(TAG, o.toString());
        } catch (Exception e) {
            Log.i(TAG, "{\"evt\":\"emit_error\"}");
        }
    }

    private static String hex(byte[] b) {
        StringBuilder s = new StringBuilder();
        for (byte x : b) s.append(String.format("%02x", x));
        return s.toString();
    }

    // ---- auth / http ----------------------------------------------------------------------

    private static SharedPreferences prefs(Context c) {
        return c.getSharedPreferences("target_prefs", Context.MODE_PRIVATE);
    }

    private static String token(Context c) throws Exception {
        return new JSONObject(prefs(c).getString("auth_json", "{}")).optString("access_token", "");
    }

    private static boolean refresh(Context c) throws Exception {
        String auth = prefs(c).getString("auth_json", "{}");
        Request r = new Request.Builder()
                .url(BuildConfig.SUPABASE_URL + "/auth/v1/token?grant_type=refresh_token")
                .post(RequestBody.create(auth, MediaType.parse("application/json")))
                .addHeader("apikey", BuildConfig.SUPABASE_KEY).build();
        try (Response resp = HTTP.newCall(r).execute()) {
            if (!resp.isSuccessful()) return false;
            prefs(c).edit().putString("auth_json", resp.body().string()).apply();
            return true;
        }
    }

    /** Authenticated call with a single refresh-and-retry on 401. Returns {code, body}. */
    private static Object[] call(Context c, String method, String path, String json) throws Exception {
        for (int attempt = 0; attempt < 2; attempt++) {
            Request.Builder b = new Request.Builder().url(BuildConfig.SUPABASE_URL + path)
                    .addHeader("apikey", BuildConfig.SUPABASE_KEY)
                    .addHeader("Authorization", "Bearer " + token(c));
            if (json != null) b.method(method, RequestBody.create(json, MediaType.parse("application/json")));
            long t0 = System.currentTimeMillis();
            try (Response resp = HTTP.newCall(b.build()).execute()) {
                String body = resp.body() != null ? resp.body().string() : "";
                if (resp.code() == 401 && attempt == 0 && refresh(c)) continue;
                emit("http", "path", path, "code", resp.code(), "ms", System.currentTimeMillis() - t0);
                return new Object[]{resp.code(), body};
            }
        }
        return new Object[]{401, ""};
    }

    // ---- commands -------------------------------------------------------------------------

    private static void handle(Context c, String cmd, Intent in) throws Exception {
        String sub = in.getStringExtra("sub");
        switch (cmd) {
            case "status": {
                JSONObject auth = new JSONObject(prefs(c).getString("auth_json", "{}"));
                JSONObject user = auth.optJSONObject("user");
                emit("status", "version", BuildConfig.VERSION_NAME,
                        "logged_in", auth.has("access_token"),
                        "user", user != null ? user.optString("email") : JSONObject.NULL,
                        "ble_connected", link != null, "session_sub", sessionSub == null ? JSONObject.NULL : sessionSub,
                        "mode", mode);
                break;
            }
            case "set_auth": {
                String json = new String(Base64.decode(in.getStringExtra("b64"), Base64.DEFAULT));
                new JSONObject(json); // validate
                prefs(c).edit().putString("auth_json", json).commit();
                emit("set_auth", "ok", true);
                break;
            }
            case "refresh":
                emit("refresh", "ok", refresh(c));
                break;
            case "scan":
                scan(c, parseInt(in.getStringExtra("secs"), 5));
                break;
            case "session":
                mode = in.getStringExtra("mode") != null ? in.getStringExtra("mode") : "approve";
                session(c, sub);
                break;
            case "cancel":
                if (link == null) { emit("cancel", "ok", false, "error", "no_connection"); break; }
                link.writeCharacteristic(CHR, new byte[]{CMD_CANCEL_SESSION}).blockingGet();
                emit("cancel", "ok", true);
                break;
            case "write": {
                if (link == null) { emit("write", "ok", false, "error", "no_connection"); break; }
                String h = in.getStringExtra("hex");
                byte[] b = new byte[h.length() / 2];
                for (int i = 0; i < b.length; i++) b[i] = (byte) Integer.parseInt(h.substring(2 * i, 2 * i + 2), 16);
                link.writeCharacteristic(CHR, b).blockingGet();
                emit("write", "ok", true, "raw", h);
                break;
            }
            case "disconnect":
                dispose();
                emit("disconnect", "ok", true);
                break;
            case "send_credit": {
                JSONObject body = new JSONObject();
                body.put("subdomain", Integer.parseInt(sub));
                body.put("amount", Double.parseDouble(in.getStringExtra("amount")));
                Object[] r = call(c, "POST", "/functions/v1/send-credit", body.toString());
                emit("send_credit", "code", r[0], "body", r[1]);
                break;
            }
            case "sales": {
                int limit = parseInt(in.getStringExtra("limit"), 5);
                Object[] r = call(c, "GET", "/rest/v1/sales?select=*,embedded(subdomain)&order=created_at.desc&limit=" + limit, null);
                emit("sales", "code", r[0], "body", r[1]);
                break;
            }
            default:
                emit("error", "message", "unknown cmd " + cmd);
        }
    }

    private static int parseInt(String s, int def) {
        try { return Integer.parseInt(s); } catch (Exception e) { return def; }
    }

    private static RxBleClient ble(Context c) {
        if (client == null) client = RxBleClient.create(c);
        return client;
    }

    private static void dispose() {
        if (conn != null) conn.dispose();
        conn = null;
        link = null;
        sessionSub = null;
    }

    @SuppressLint("CheckResult")
    private static void scan(Context c, int secs) {
        Map<String, Integer> found = new TreeMap<>();
        Disposable d = ble(c).scanBleDevices(new ScanSettings.Builder()
                        .setScanMode(ScanSettings.SCAN_MODE_LOW_LATENCY).build(), new ScanFilter.Builder().build())
                .filter(r -> r.getBleDevice().getName() != null && r.getBleDevice().getName().endsWith(".vmflow.xyz"))
                .subscribe(r -> {
                    synchronized (found) {
                        found.put(r.getBleDevice().getName() + "|" + r.getBleDevice().getMacAddress(), r.getRssi());
                    }
                }, t -> emit("scan_error", "message", String.valueOf(t)));
        try { Thread.sleep(secs * 1000L); } catch (InterruptedException ignored) { }
        d.dispose();
        try {
            JSONObject o = new JSONObject();
            synchronized (found) { for (Map.Entry<String, Integer> e : found.entrySet()) o.put(e.getKey(), e.getValue()); }
            emit("scan", "devices", o);
        } catch (Exception ignored) { }
    }

    /** Same protocol as NearestFragment: BEGIN SESSION, then answer VEND REQUEST via request-credit. */
    @SuppressLint("CheckResult")
    private static void session(Context c, String sub) {
        dispose();
        String name = sub + ".vmflow.xyz";
        emit("session", "phase", "scanning", "name", name, "mode", mode);
        RxBleDevice dev;
        try {
            dev = ble(c).scanBleDevices(new ScanSettings.Builder()
                            .setScanMode(ScanSettings.SCAN_MODE_LOW_LATENCY).build(), new ScanFilter.Builder().setDeviceName(name).build())
                    .firstElement().timeout(10, TimeUnit.SECONDS).blockingGet().getBleDevice();
        } catch (Exception e) {
            emit("session", "phase", "not_found", "name", name, "message", String.valueOf(e));
            return;
        }
        sessionSub = sub;
        final long t0 = System.currentTimeMillis();
        emit("session", "phase", "connecting", "mac", dev.getMacAddress());
        conn = dev.establishConnection(false)
                .flatMap(rx -> rx.writeCharacteristic(CHR, new byte[]{CMD_BEGIN_SESSION}).toObservable()
                        .flatMap(ok -> {
                            link = rx;
                            emit("session", "phase", "begin_sent", "ms", System.currentTimeMillis() - t0);
                            return rx.setupNotification(CHR).flatMap(obs -> obs.flatMap(n -> onNotify(c, rx, sub, n)));
                        }))
                .retry(2, t -> link == null) // GATT 133 on fast reconnects: retry only before BEGIN SESSION
                .subscribe(r -> { }, t -> {
                    emit("session", "phase", "ble_error", "message", String.valueOf(t));
                    link = null;
                    sessionSub = null;
                }, () -> emit("session", "phase", "complete"));
    }

    private static Observable<byte[]> onNotify(Context c, RxBleConnection rx, String sub, byte[] n) throws Exception {
        int price = n.length >= 5 ? ((n[1] & 0xff) << 24) | ((n[2] & 0xff) << 16) | ((n[3] & 0xff) << 8) | (n[4] & 0xff) : -1;
        int item = n.length >= 7 ? ((n[5] & 0xff) << 8) | (n[6] & 0xff) : -1;
        String kind;
        switch (n[0]) {
            case 0x0a: kind = "vend_request"; break;
            case 0x0b: kind = "vend_success"; break;
            case 0x0c: kind = "vend_failure"; break;
            case 0x0d: kind = "session_complete"; break;
            default: kind = "unknown";
        }
        emit("ble_notify", "kind", kind, "raw", hex(n), "len", n.length, "price", price, "item", item);

        if (n[0] == 0x0d) {
            EXEC.execute(AdbBridge::dispose);
            return Observable.empty();
        }
        if (n[0] != 0x0a) return Observable.empty();

        if ("ignore".equals(mode)) return Observable.empty();
        if ("deny".equals(mode)) {
            emit("vend_decision", "decision", "deny");
            return rx.writeCharacteristic(CHR, new byte[]{CMD_CANCEL_SESSION}).toObservable();
        }
        JSONObject body = new JSONObject();
        body.put("payload", Base64.encodeToString(n, Base64.NO_WRAP));
        body.put("subdomain", sub);
        Object[] r;
        try {
            r = call(c, "POST", "/functions/v1/request-credit", body.toString());
        } catch (Exception e) {
            // Same as the UI: a network failure cancels the session instead of leaving the VMC waiting.
            emit("vend_decision", "decision", "network_error", "message", String.valueOf(e));
            return rx.writeCharacteristic(CHR, new byte[]{CMD_CANCEL_SESSION}).toObservable();
        }
        if ((int) r[0] == 200) {
            JSONObject resp = new JSONObject((String) r[1]);
            byte[] approve = Base64.decode(resp.getString("payload"), Base64.NO_WRAP);
            emit("vend_decision", "decision", "approve", "sales_id", resp.opt("sales_id"), "raw", hex(approve));
            return rx.writeCharacteristic(CHR, approve).toObservable();
        }
        emit("vend_decision", "decision", "server_error", "code", r[0], "body", r[1]);
        return rx.writeCharacteristic(CHR, new byte[]{CMD_CANCEL_SESSION}).toObservable();
    }
}
