package local.rutasguaguas;

import android.Manifest;
import android.app.Activity;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.ActivityNotFoundException;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.media.AudioAttributes;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.PowerManager;
import android.provider.Settings;
import androidx.activity.result.ActivityResult;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;

/**
 * Funciones nativas propias de la app (sin paquetes de npm): estado y ajustes de batería e
 * inicio automático de HyperOS/MIUI, permiso de notificaciones, avisos de bajada como
 * notificación (para cuando la app no está delante) y guardar y abrir la copia de los favoritos
 * con los selectores de documentos de Android (la WebView no hace descargas).
 *
 * Desde JS: Capacitor.Plugins.Nativo.metodo({...}) (ver app/src/nativo.js).
 */
@CapacitorPlugin(
    name = "Nativo",
    permissions = { @Permission(alias = "notificaciones", strings = { Manifest.permission.POST_NOTIFICATIONS }) }
)
public class Nativo extends Plugin {

    /*
     * Un canal por aviso, con su vibración y su sonido (res/raw, de pipeline/sonidos_avisos.py).
     * Android no deja cambiar la vibración ni el sonido de un canal ya creado: si cambian, el id
     * del canal pasa a la versión siguiente (_v2...) y el viejo se borra en crearCanales().
     * Los patrones son los de PATRONES en app/src/nativo.js (un test lo comprueba).
     */
    static final String CANAL_PREPARATE = "aviso_preparate_v2";
    static final String CANAL_TIMBRE = "aviso_timbre_v1";
    /** Canales de versiones anteriores, que se borran. */
    static final String[] CANALES_VIEJOS = { "avisos_v1", "aviso_preparate_v1" };
    /** Vibración de "Prepárate" (espera, vibra, pausa, vibra...; ms). */
    // 3 de medio segundo: la de 2 toques cortos se confundía con un mensaje
    static final long[] VIBRACION_PREPARATE = { 0, 500, 250, 500, 250, 500 };
    /** Vibración de "Toca el timbre". */
    static final long[] VIBRACION_TIMBRE = { 0, 700, 250, 700, 250, 700, 800, 700, 250, 700, 250, 700 };

    /**
     * Crea un canal de aviso (importancia alta: suena, vibra y se ve encima).
     * @param ctx contexto.
     * @param id id del canal.
     * @param nombre nombre que se ve en los ajustes de notificaciones.
     * @param vibracion patrón de vibración.
     * @param sonido recurso de res/raw.
     * @return el canal.
     */
    private static NotificationChannel canal(Context ctx, String id, String nombre, long[] vibracion, int sonido) {
        NotificationChannel c = new NotificationChannel(id, nombre, NotificationManager.IMPORTANCE_HIGH);
        c.setDescription("Aviso de bajada del seguimiento en ruta");
        c.enableVibration(true);
        c.setVibrationPattern(vibracion);
        AudioAttributes audio = new AudioAttributes.Builder()
            .setUsage(AudioAttributes.USAGE_NOTIFICATION_EVENT)
            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
            .build();
        c.setSound(Uri.parse("android.resource://" + ctx.getPackageName() + "/" + sonido), audio);
        return c;
    }

    /**
     * Crea los canales de los avisos y borra los de versiones anteriores.
     * @param ctx contexto.
     */
    static void crearCanales(Context ctx) {
        NotificationManager nm = ctx.getSystemService(NotificationManager.class);
        for (String viejo : CANALES_VIEJOS) nm.deleteNotificationChannel(viejo);
        nm.createNotificationChannel(canal(ctx, CANAL_PREPARATE, "Prepárate", VIBRACION_PREPARATE, R.raw.aviso_preparate));
        nm.createNotificationChannel(canal(ctx, CANAL_TIMBRE, "Toca el timbre", VIBRACION_TIMBRE, R.raw.aviso_timbre));
    }

    /** Tamaño máximo de un fichero abierto (el de MAX_FICHERO en app/src/favoritos.js; un test lo comprueba). */
    static final int MAX_FICHERO = 1000000;

    /** Acción del atajo "Ir a casa" (res/xml/atajos.xml). */
    static final String ACCION_CASA = "local.rutasguaguas.IR_A_CASA";

    /** Acción de un atajo aún no atendida por la web ("casa"), o null. */
    private String accionPendiente = null;

    /** Crea los canales y anota el atajo si la app se ha abierto con él. */
    @Override
    public void load() {
        crearCanales(getContext());
        leerAccion(getActivity().getIntent());
        // Visibilidad real de la app para la web (con WebViewViva, document.visibilityState no la dice)
        WebViewViva w = webViewViva();
        if (w != null) w.setOyente((visible) -> {
            JSObject r = new JSObject();
            r.put("visible", visible);
            notifyListeners("visibilidad", r);
        });
    }

    /** @return la WebView de la app si es WebViewViva (null si no). */
    private WebViewViva webViewViva() {
        return getBridge().getWebView() instanceof WebViewViva w ? w : null;
    }

    /**
     * Mantiene viva la web con el móvil bloqueado o la app detrás (ver WebViewViva), o lo quita.
     * @param call {si: true durante un viaje con avisos}. Devuelve {hecho: si la WebView lo admite}.
     */
    @PluginMethod
    public void mantenerViva(PluginCall call) {
        boolean si = Boolean.TRUE.equals(call.getBoolean("si", false));
        WebViewViva w = webViewViva();
        JSObject r = new JSObject();
        r.put("hecho", w != null);
        if (w == null) { call.resolve(r); return; }
        getActivity().runOnUiThread(() -> {
            w.mantenerViva(si);
            call.resolve(r);
        });
    }

    /**
     * Si la app se ve de verdad (no la document.visibilityState de la web, que con WebViewViva
     * activa siempre es "visible").
     * @param call sin parámetros. Devuelve {visible}.
     */
    @PluginMethod
    public void visibilidad(PluginCall call) {
        WebViewViva w = webViewViva();
        JSObject r = new JSObject();
        r.put("visible", w == null || w.visibleDeVerdad());
        call.resolve(r);
    }

    /**
     * Atajo con la app ya abierta (MainActivity es singleTask): se anota y se avisa a la web.
     * @param intent intent nuevo.
     */
    @Override
    protected void handleOnNewIntent(Intent intent) {
        super.handleOnNewIntent(intent);
        if (leerAccion(intent)) notifyListeners("accion", new JSObject());
    }

    /**
     * Anota la acción de un atajo y la quita del intent, para que no se repita si Android vuelve
     * a crear la actividad (al girar, o al volver tras cerrarla el sistema).
     * Cualquier app puede abrir esta actividad con esa acción (está exportada, como toda
     * actividad de inicio): solo calcula una ruta en pantalla, no devuelve nada.
     * @param intent intent con el que se ha abierto la actividad.
     * @return true si era un atajo.
     */
    private boolean leerAccion(Intent intent) {
        if (intent == null || !ACCION_CASA.equals(intent.getAction())) return false;
        accionPendiente = "casa";
        intent.setAction(Intent.ACTION_MAIN);
        return true;
    }

    /**
     * Devuelve la acción pendiente de un atajo y la borra (se atiende una sola vez).
     * @param call sin parámetros. Devuelve {accion}: "casa", o sin accion si no hay.
     */
    @PluginMethod
    public void accionPendiente(PluginCall call) {
        JSObject r = new JSObject();
        if (accionPendiente != null) r.put("accion", accionPendiente);
        accionPendiente = null;
        call.resolve(r);
    }

    /**
     * Estado de los ajustes: batería sin optimizar, permiso de notificaciones y fabricante.
     * @param call sin parámetros. Devuelve {bateria, notificaciones, xiaomi}.
     */
    @PluginMethod
    public void estado(PluginCall call) {
        Context ctx = getContext();
        PowerManager pm = ctx.getSystemService(PowerManager.class);
        JSObject r = new JSObject();
        r.put("bateria", pm != null && pm.isIgnoringBatteryOptimizations(ctx.getPackageName()));
        r.put("notificaciones", NotificationManagerCompat.from(ctx).areNotificationsEnabled());
        String fab = Build.MANUFACTURER == null ? "" : Build.MANUFACTURER.toLowerCase();
        r.put("xiaomi", fab.contains("xiaomi") || fab.contains("redmi") || fab.contains("poco"));
        // Importancia actual de cada canal (el usuario o HyperOS pueden bajarla): 4 = alta
        // (suena, vibra y sale encima), 3 = por defecto (suena), 2 o menos = sin sonido; -1 si no existe
        NotificationManager nm = ctx.getSystemService(NotificationManager.class);
        r.put("canalPreparate", importancia(nm, CANAL_PREPARATE));
        r.put("canalTimbre", importancia(nm, CANAL_TIMBRE));
        call.resolve(r);
    }

    /**
     * Importancia de un canal de notificaciones.
     * @param nm gestor de notificaciones (puede ser null).
     * @param id id del canal.
     * @return la importancia, o -1 si el canal no existe.
     */
    private static int importancia(NotificationManager nm, String id) {
        NotificationChannel c = nm == null ? null : nm.getNotificationChannel(id);
        return c == null ? -1 : c.getImportance();
    }

    /**
     * Pide el permiso de notificaciones (Android 13 o posterior; antes no hace falta).
     * @param call sin parámetros. Devuelve {concedido}.
     */
    @PluginMethod
    public void pedirNotificaciones(PluginCall call) {
        if (Build.VERSION.SDK_INT < 33 || getPermissionState("notificaciones") == PermissionState.GRANTED) {
            JSObject r = new JSObject();
            r.put("concedido", NotificationManagerCompat.from(getContext()).areNotificationsEnabled());
            call.resolve(r);
            return;
        }
        requestPermissionForAlias("notificaciones", call, "notificacionesRespondido");
    }

    /**
     * Respuesta del usuario al permiso de notificaciones.
     * @param call la llamada original.
     */
    @PermissionCallback
    private void notificacionesRespondido(PluginCall call) {
        JSObject r = new JSObject();
        r.put("concedido", getPermissionState("notificaciones") == PermissionState.GRANTED);
        call.resolve(r);
    }

    /**
     * Abre la primera de estas pantallas que exista.
     * @param intents candidatas, en orden.
     * @return true si se abrió alguna.
     */
    private boolean abrirPrimera(Intent... intents) {
        for (Intent i : intents) {
            try {
                i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                getContext().startActivity(i);
                return true;
            } catch (ActivityNotFoundException | SecurityException e) {
                // siguiente candidata
            }
        }
        return false;
    }

    /** Ficha de la app en los ajustes del sistema (último recurso). */
    private Intent ficha() {
        return new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + getContext().getPackageName()));
    }

    /**
     * Ajuste de batería: en HyperOS/MIUI, la pantalla "Ahorro de batería" de la app (donde se
     * elige "Sin restricciones"); si no existe, el diálogo de Android para no optimizar la
     * batería; y si tampoco, la ficha de la app.
     * @param call sin parámetros. Devuelve {abierto}.
     */
    @PluginMethod
    public void abrirBateria(PluginCall call) {
        String pkg = getContext().getPackageName();
        Intent miui = new Intent().setComponent(new ComponentName("com.miui.powerkeeper", "com.miui.powerkeeper.ui.HiddenAppsConfigActivity"));
        miui.putExtra("package_name", pkg);
        miui.putExtra("package_label", "Guaguas");
        Intent android = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:" + pkg));
        JSObject r = new JSObject();
        r.put("abierto", abrirPrimera(miui, android, ficha()));
        call.resolve(r);
    }

    /**
     * Inicio automático de HyperOS/MIUI (Seguridad > Inicio automático); en otros móviles, la
     * ficha de la app.
     * @param call sin parámetros. Devuelve {abierto}.
     */
    @PluginMethod
    public void abrirInicioAutomatico(PluginCall call) {
        Intent miui = new Intent().setComponent(new ComponentName("com.miui.securitycenter", "com.miui.permcenter.autostart.AutoStartManagementActivity"));
        JSObject r = new JSObject();
        r.put("abierto", abrirPrimera(miui, ficha()));
        call.resolve(r);
    }

    /**
     * Publica la notificación de un aviso de bajada (al tocarla se abre la app), en el canal de
     * su tipo: suena y vibra con lo del canal, esté la app delante o detrás.
     * @param ctx contexto.
     * @param id número del aviso (el mismo id sustituye al anterior).
     * @param titulo título.
     * @param texto texto.
     * @param tipo "preparate" o "timbre" (elige el canal).
     * @throws SecurityException sin permiso de notificaciones.
     */
    static void publicar(Context ctx, int id, String titulo, String texto, String tipo) {
        Intent abrir = ctx.getPackageManager().getLaunchIntentForPackage(ctx.getPackageName());
        if (abrir != null) abrir.addFlags(Intent.FLAG_ACTIVITY_REORDER_TO_FRONT);
        PendingIntent pi = abrir == null ? null : PendingIntent.getActivity(ctx, 1, abrir, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        String canal = "timbre".equals(tipo) ? CANAL_TIMBRE : CANAL_PREPARATE;
        NotificationCompat.Builder b = new NotificationCompat.Builder(ctx, canal)
            .setSmallIcon(R.drawable.ic_aviso) // silueta: con el icono a color sale un cuadrado blanco
            .setContentTitle(titulo)
            .setContentText(texto)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setCategory(NotificationCompat.CATEGORY_NAVIGATION)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC) // con el móvil bloqueado se lee entera
            .setAutoCancel(true);
        if (pi != null) b.setContentIntent(pi);
        NotificationManagerCompat.from(ctx).notify(id, b.build());
    }

    /**
     * Notificación de un aviso de bajada (ver publicar).
     * @param call {id: número del aviso, titulo, texto, canal: "preparate" o "timbre"}.
     */
    @PluginMethod
    public void aviso(PluginCall call) {
        try {
            publicar(getContext(), call.getInt("id", 1), call.getString("titulo", "Guaguas"), call.getString("texto", ""), call.getString("canal"));
            call.resolve();
        } catch (SecurityException e) {
            call.reject("Sin permiso de notificaciones", "SIN_PERMISO");
        }
    }

    /** Número del aviso de prueba (distinto del de los avisos de bajada). */
    static final int ID_PRUEBA = 2;

    /**
     * Aviso de prueba: la notificación de "Toca el timbre" pasados unos segundos, con la espera
     * en Java (no depende de la web): da tiempo a bloquear el móvil y ver si suena y vibra.
     * @param call {segundos: espera, de 1 a 60 (por defecto 10)}. Responde al programarla.
     */
    @PluginMethod
    public void avisoDePrueba(PluginCall call) {
        int seg = Math.max(1, Math.min(60, call.getInt("segundos", 10)));
        Context ctx = getContext().getApplicationContext();
        new Handler(Looper.getMainLooper()).postDelayed(() -> {
            try {
                publicar(ctx, ID_PRUEBA, "Guaguas: aviso de prueba", "Así suena y vibra \"Toca el timbre\"", "timbre");
            } catch (SecurityException e) {
                // sin permiso: no hay nada que enseñar (la web ya lo dice en los ajustes)
            }
        }, seg * 1000L);
        call.resolve();
    }

    /**
     * "Guardar como" de Android (el usuario elige carpeta y nombre) para un fichero de texto.
     * Sin permisos: solo se escribe en el documento que el usuario crea.
     * @param call {nombre, texto, tipo (MIME, por defecto application/json)}. Devuelve {guardado}.
     */
    @PluginMethod
    public void guardarFichero(PluginCall call) {
        if (call.getString("texto") == null) {
            call.reject("Falta el contenido del fichero");
            return;
        }
        Intent i = new Intent(Intent.ACTION_CREATE_DOCUMENT)
            .addCategory(Intent.CATEGORY_OPENABLE)
            .setType(call.getString("tipo", "application/json"))
            .putExtra(Intent.EXTRA_TITLE, call.getString("nombre", "guaguas.json"));
        startActivityForResult(call, i, "alGuardarFichero");
    }

    /**
     * Vuelta del "Guardar como": escribe el texto (UTF-8) en el documento elegido.
     * @param call la llamada de guardarFichero.
     * @param r resultado de la pantalla del sistema.
     */
    @ActivityCallback
    private void alGuardarFichero(PluginCall call, ActivityResult r) {
        if (call == null) return;
        JSObject res = new JSObject();
        Uri uri = r.getResultCode() == Activity.RESULT_OK && r.getData() != null ? r.getData().getData() : null;
        if (uri == null) {
            res.put("guardado", false); // cancelado
            call.resolve(res);
            return;
        }
        // "wt": si el documento ya existía, se vacía antes de escribir
        try (OutputStream o = getContext().getContentResolver().openOutputStream(uri, "wt")) {
            if (o == null) throw new IOException("sin acceso al documento");
            o.write(call.getString("texto").getBytes(StandardCharsets.UTF_8));
            res.put("guardado", true);
            call.resolve(res);
        } catch (IOException | SecurityException e) {
            call.reject("No se ha podido guardar el fichero: " + e.getMessage());
        }
    }

    /**
     * Selector de documentos de Android para abrir un fichero de texto. Con cualquier tipo: muchos
     * gestores dan a los .json un tipo genérico y saldrían en gris; el contenido lo valida la web.
     * @param call sin parámetros. Devuelve {abierto, texto}.
     */
    @PluginMethod
    public void abrirFichero(PluginCall call) {
        Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*");
        startActivityForResult(call, i, "alAbrirFichero");
    }

    /**
     * Vuelta del selector: lee el documento como UTF-8, como mucho MAX_FICHERO bytes.
     * @param call la llamada de abrirFichero.
     * @param r resultado de la pantalla del sistema.
     */
    @ActivityCallback
    private void alAbrirFichero(PluginCall call, ActivityResult r) {
        if (call == null) return;
        JSObject res = new JSObject();
        Uri uri = r.getResultCode() == Activity.RESULT_OK && r.getData() != null ? r.getData().getData() : null;
        if (uri == null) {
            res.put("abierto", false); // cancelado
            call.resolve(res);
            return;
        }
        try (InputStream in = getContext().getContentResolver().openInputStream(uri)) {
            if (in == null) throw new IOException("sin acceso al documento");
            ByteArrayOutputStream b = new ByteArrayOutputStream();
            byte[] trozo = new byte[8192];
            for (int n; (n = in.read(trozo)) != -1; ) {
                b.write(trozo, 0, n);
                // Se corta en cuanto pasa del máximo: un fichero enorme no llega a la memoria entero
                if (b.size() > MAX_FICHERO) {
                    call.reject("El fichero es demasiado grande para ser una copia de favoritos (máximo 1 MB).");
                    return;
                }
            }
            res.put("abierto", true);
            res.put("texto", new String(b.toByteArray(), StandardCharsets.UTF_8));
            call.resolve(res);
        } catch (IOException | SecurityException e) {
            call.reject("No se ha podido abrir el fichero: " + e.getMessage());
        }
    }
}
