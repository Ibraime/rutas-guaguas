package local.rutasguaguas;

import android.content.Context;
import android.util.AttributeSet;
import android.view.View;
import com.getcapacitor.CapacitorWebView;

/**
 * WebView de la app (sustituye a la de Capacitor con res/layout/capacitor_bridge_layout_main.xml).
 *
 * Con el móvil bloqueado o la app detrás, Chromium da la página por oculta y, a los pocos
 * minutos, deja de ejecutar su JS: las posiciones del GPS de fondo se quedan en cola y el
 * seguimiento y los avisos llegan de golpe al desbloquear (medido en un móvil: hasta 19 min de
 * retraso; el proceso no estaba congelado por Android, solo parado). Mientras haya un viaje con
 * avisos (mantenerViva), a Chromium se le dice que la ventana sigue visible, como si se estuviera
 * mirando la pantalla: el JS sigue. Con la pantalla apagada no se dibuja nada; el gasto es de CPU.
 * Al acabar el viaje se le pasa la visibilidad real.
 */
public class WebViewViva extends CapacitorWebView {

    /** Si se mantiene viva (solo se cambia desde el hilo principal). */
    private boolean viva = false;
    /** Última visibilidad real de la ventana. */
    private int real = View.VISIBLE;
    /** A quién avisar de la visibilidad real (la web la usa para el registro del viaje). */
    private Oyente oyente = null;

    /** Recibe la visibilidad real de la ventana. */
    public interface Oyente {
        /**
         * La ventana de la app pasa a verse o a no verse.
         * @param visible si se ve.
         */
        void alCambiar(boolean visible);
    }

    /**
     * Constructor que usa el layout.
     * @param context contexto.
     * @param attrs atributos del layout.
     */
    public WebViewViva(Context context, AttributeSet attrs) {
        super(context, attrs);
    }

    /**
     * Pone el oyente de la visibilidad real.
     * @param o oyente (null para quitarlo).
     */
    public void setOyente(Oyente o) {
        oyente = o;
    }

    /** @return si la ventana se ve de verdad. */
    public boolean visibleDeVerdad() {
        return real == View.VISIBLE;
    }

    /**
     * Enciende o apaga el modo "siempre visible". Llamar desde el hilo principal.
     * @param si true durante un viaje con avisos.
     */
    public void mantenerViva(boolean si) {
        if (viva == si) return;
        viva = si;
        // Al apagarlo, Chromium recibe la visibilidad real (si la app está detrás, se oculta ya)
        super.onWindowVisibilityChanged(si ? View.VISIBLE : real);
    }

    /**
     * Cambio de visibilidad de la ventana: se anota el real y, en modo viva, a Chromium siempre
     * le llega VISIBLE.
     * @param visibility visibilidad real.
     */
    @Override
    protected void onWindowVisibilityChanged(int visibility) {
        boolean cambia = (visibility == View.VISIBLE) != (real == View.VISIBLE);
        real = visibility;
        super.onWindowVisibilityChanged(viva ? View.VISIBLE : visibility);
        if (cambia && oyente != null) oyente.alCambiar(visibility == View.VISIBLE);
    }
}
