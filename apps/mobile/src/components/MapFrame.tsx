import React, { forwardRef, useEffect, useImperativeHandle, useRef } from "react";
import { Platform, StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";
import { WebView } from "react-native-webview";
import { pinFromFrameEvent } from "../screens/shopping-cart/orders";
import { GATEWAY_BASE_URL } from "../services/api";
import { mapPageBaseUrl, parseTileMessage } from "../services/mapTiles";

/**
 * The phone page's base URL (the app's gateway origin): tile requests then carry a Referer naming this app, which the
 * OpenStreetMap tile servers require (services/mapTiles.ts). Without it the page has no origin and gets blocked tiles.
 */
const PAGE_BASE_URL = mapPageBaseUrl(GATEWAY_BASE_URL) ?? undefined;

/** The page's tile statistics: never handed to the screens; a failure is logged (development builds). */
const handledTileMessage = (data: unknown): boolean => {
  const stats = parseTileMessage(data);
  if (!stats) return false;
  if (stats.errors > 0 && typeof __DEV__ !== "undefined" && __DEV__) console.warn(`[MapFrame] map tiles: ${stats.loaded} loaded, ${stats.errors} failed`);
  return true;
};

type Props = {
  html: string;
  style?: StyleProp<ViewStyle>;
  interactive?: boolean;
  accessibilityLabel?: string;
  /** Text the page posts (the map picker's pin moves). Web: only messages from this iframe that are coordinates. */
  onMessage?: (data: string) => void;
  /** Web: which texts from this iframe are accepted instead of coordinates (the shipper map's "pin:<n>" taps). */
  acceptMessage?: (data: string) => boolean;
};
/** postMessage: send text to the page (the map picker moves its pin). */
export type MapFrameHandle = { postMessage: (data: string) => void };

/**
 * A Leaflet / OpenStreetMap page (built with services/mapTiles.ts). Phones: react-native-webview, loaded with the
 * gateway origin as base URL (tile Referer). Web: the same page in an iframe (react-native-webview is native-only; a
 * srcdoc page sends the app's origin as Referer); messages go both ways with window.postMessage. `interactive` false lets taps fall through to a
 * parent Pressable (the small map in an order).
 */
const MapFrame = forwardRef<MapFrameHandle, Props>(function MapFrame({ html, style, interactive = true, accessibilityLabel, onMessage, acceptMessage }, ref) {
  const webView = useRef<WebView<{}>>(null);
  const iframe = useRef<{ contentWindow: { postMessage: (data: string, origin: string) => void } | null } | null>(null);
  useImperativeHandle(ref, () => ({
    postMessage: (data: string) => {
      if (Platform.OS === "web") iframe.current?.contentWindow?.postMessage(data, "*");
      else webView.current?.postMessage(data);
    },
  }), []);

  // Web: listen to the iframe's messages (sandboxed page: origin "null", so the source window is what is checked).
  useEffect(() => {
    if (Platform.OS !== "web" || !onMessage) return undefined;
    const target = globalThis as unknown as { addEventListener: (type: string, listener: (event: { source: unknown; data: unknown }) => void) => void; removeEventListener: (type: string, listener: (event: { source: unknown; data: unknown }) => void) => void };
    const listener = (event: { source: unknown; data: unknown }) => {
      const own = iframe.current?.contentWindow ?? null;
      if (own && event.source === own && handledTileMessage(event.data)) return;
      if (acceptMessage) {
        if (own && event.source === own && typeof event.data === "string" && acceptMessage(event.data)) onMessage(event.data);
        return;
      }
      if (pinFromFrameEvent(event, own)) onMessage(event.data as string);
    };
    target.addEventListener("message", listener);
    return () => target.removeEventListener("message", listener);
  }, [onMessage, acceptMessage]);

  if (Platform.OS === "web") {
    return (
      <View style={[local.frame, style]} pointerEvents={interactive ? "auto" : "none"} accessibilityLabel={accessibilityLabel}>
        {React.createElement("iframe", {
          ref: iframe,
          srcDoc: html,
          title: accessibilityLabel ?? "Bản đồ",
          style: { border: 0, height: "100%", width: "100%", pointerEvents: interactive ? "auto" : "none" },
          sandbox: "allow-scripts",
        })}
      </View>
    );
  }
  return (
    <View style={[local.frame, style]} pointerEvents={interactive ? "auto" : "none"} accessibilityLabel={accessibilityLabel}>
      <WebView
        ref={webView}
        originWhitelist={["*"]}
        source={PAGE_BASE_URL ? { html, baseUrl: PAGE_BASE_URL } : { html }}
        scrollEnabled={interactive}
        onMessage={(event) => { const data = event.nativeEvent.data; if (!handledTileMessage(data)) onMessage?.(data); }}
        javaScriptEnabled
        domStorageEnabled
      />
    </View>
  );
});

export default MapFrame;

const local = StyleSheet.create({ frame: { overflow: "hidden" } });
