package com.personal.workstation;

import android.content.Context;
import android.content.res.Configuration;
import android.view.ContextThemeWrapper;
import android.view.LayoutInflater;
import android.view.View;
import android.view.inspector.WindowInspector;
import android.webkit.WebView;
import android.widget.LinearLayout;
import android.widget.TextView;

import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.test.core.app.ActivityScenario;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.filters.SdkSuppress;
import androidx.test.platform.app.InstrumentationRegistry;

import com.getcapacitor.JSObject;
import com.getcapacitor.PluginCall;

import org.junit.Test;
import org.junit.runner.RunWith;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

@RunWith(AndroidJUnit4.class)
public class WebContainerToolbarTest {
    @Test public void longTitleDoesNotTakeHeightFromTheWebPage() {
        var instrumentation = InstrumentationRegistry.getInstrumentation();
        instrumentation.runOnMainSync(() -> {
            Context app = instrumentation.getTargetContext();
            Configuration largeText = new Configuration(app.getResources().getConfiguration());
            largeText.fontScale = 2f;
            Context context = new ContextThemeWrapper(app.createConfigurationContext(largeText),
                android.R.style.Theme_DeviceDefault_Light_NoActionBar);
            float density = context.getResources().getDisplayMetrics().density;

            LinearLayout window = new LinearLayout(context);
            window.setOrientation(LinearLayout.VERTICAL);
            View toolbar = LayoutInflater.from(context).inflate(R.layout.web_container_toolbar, window, false);
            window.addView(toolbar);
            View webContent = new View(context);
            window.addView(webContent, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 0, 1));
            TextView title = toolbar.findViewById(R.id.web_toolbar_title);
            title.setText("中华典藏\n这是一段用于检查手机窄屏布局的很长的网页标题");

            int width = Math.round(320 * density);
            int height = Math.round(640 * density);
            window.measure(View.MeasureSpec.makeMeasureSpec(width, View.MeasureSpec.EXACTLY),
                View.MeasureSpec.makeMeasureSpec(height, View.MeasureSpec.EXACTLY));
            window.layout(0, 0, width, height);

            assertEquals(Math.round(56 * density), toolbar.getHeight());
            assertEquals(toolbar.getBottom(), webContent.getTop());
            assertEquals(height, webContent.getBottom());
            assertEquals(1, title.getLineCount());
            assertTrue(title.getLayout().getEllipsisCount(0) > 0);
            for (int id : new int[] { R.id.web_toolbar_close, R.id.web_toolbar_back, R.id.web_toolbar_reload, R.id.web_toolbar_more }) {
                View button = toolbar.findViewById(id);
                assertEquals(Math.round(48 * density), button.getWidth());
                assertEquals(Math.round(48 * density), button.getHeight());
                assertTrue(button.getLeft() >= 0 && button.getRight() <= width);
            }
        });
    }

    @SdkSuppress(minSdkVersion = 29)
    @Test public void nativeDialogFitsBetweenTheSystemBarsAndCloses() {
        try (ActivityScenario<MainActivity> scenario = ActivityScenario.launch(MainActivity.class)) {
            scenario.onActivity(activity -> {
                var plugin = (WebContainerPlugin) activity.getBridge().getPlugin("WebContainer").getInstance();
                JSObject args = new JSObject();
                args.put("url", "https://toolbar.example.test/");
                args.put("title", "中华典藏");
                plugin.open(new PluginCall(null, "WebContainer", "test", "open", args) {
                    @Override public void resolve() {}
                    @Override public void reject(String message) { throw new AssertionError(message); }
                });
            });

            InstrumentationRegistry.getInstrumentation().waitForIdleSync();
            scenario.onActivity(activity -> {
                View close = findCloseButton();
                assertNotNull(close);
                View toolbar = (View) close.getParent();
                LinearLayout root = (LinearLayout) toolbar.getParent();
                WebView page = (WebView) root.getChildAt(root.getChildCount() - 1);
                float density = root.getResources().getDisplayMetrics().density;
                var insets = ViewCompat.getRootWindowInsets(root).getInsets(
                    WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout());
                int[] position = new int[2];
                toolbar.getLocationOnScreen(position);
                assertEquals(Math.round(56 * density), toolbar.getHeight());
                assertTrue(position[1] >= insets.top);
                assertTrue(page.getTop() >= toolbar.getBottom());
                assertTrue(page.getBottom() <= root.getHeight() - insets.bottom);
                assertTrue(page.getHeight() > toolbar.getHeight());
                assertTrue(close.performClick());
            });
            InstrumentationRegistry.getInstrumentation().waitForIdleSync();
            scenario.onActivity(activity -> assertNull(findCloseButton()));
        }
    }

    private static View findCloseButton() {
        for (View root : WindowInspector.getGlobalWindowViews()) {
            View button = root.findViewById(R.id.web_toolbar_close);
            if (button != null) return button;
        }
        return null;
    }
}
