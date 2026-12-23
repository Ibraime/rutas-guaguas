package local.rutasguaguas;

import android.os.Bundle;
import androidx.activity.EdgeToEdge;
import com.getcapacitor.BridgeActivity;

/** Actividad única: el WebView de Capacitor con la PWA de app/ y el plugin propio Nativo. */
public class MainActivity extends BridgeActivity {

    /**
     * Registra el plugin propio antes de crear el puente.
     * @param savedInstanceState estado guardado.
     */
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(Nativo.class);
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
    }
}
