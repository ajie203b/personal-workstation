package com.personal.workstation;

import android.graphics.drawable.ColorDrawable;

import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "AppAppearance")
public class AppAppearancePlugin extends Plugin {
    @PluginMethod
    public void setBackground(PluginCall call) {
        boolean dark = Boolean.TRUE.equals(call.getBoolean("dark"));
        int color = getContext().getColor(dark ? R.color.app_canvas_dark : R.color.app_canvas_light);
        getBridge().executeOnMainThread(() -> {
            getActivity().getWindow().setBackgroundDrawable(new ColorDrawable(color));
            getBridge().getWebView().setBackgroundColor(color);
            call.resolve();
        });
    }
}
