import React, { forwardRef, useEffect, useImperativeHandle, useMemo, useRef } from "react";
import { Platform, StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";
import { WebView } from "react-native-webview";
import { pinFromFrameEvent } from "../screens/shopping-cart/orders";
import { GATEWAY_BASE_URL } from "../services/api";
import { finalizeMapPage, isTileDiagnostic, MAP_WEBVIEW_USER_AGENT, mapPageBaseUrl, parseTileMessage } from "../services/mapTiles";

/** The phone page's base URL: the gateway origin, the same origin as its tiles (the gateway's tile proxy). */
const PAGE_BASE_URL = mapPageBaseUrl(GATEWAY_BASE_URL) ?? undefined;
const DEV = typeof __DEV__ !== "undefined" && __DEV__;

/** The page's tile statistics and (development) diagnostics: never handed to the screens, logged in Metro. */
const handledTileMessage = (data: unknown): boolean => {
  if (isTileDiagnostic(data)) {
    if (DEV) console.warn(`[MapFrame] ${data}`);
    return true;
  }
  const stats = parseTileMessage(data);
  if (!stats) return false;
  if (stats.errors > 0 && DEV) console.warn(`[MapFrame] map tiles: ${stats.loaded} loaded, ${stats.errors} failed`);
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
 * A Leaflet / OpenStreetMap page (built with services/mapTiles.ts; tiles through the gateway's /api/map-tiles proxy).
 * Phones: react-native-webview, loaded with the gateway origin as base URL and a non-browser User-Agent. Web: the same
 * page in an iframe (react-native-webview is native-only); messages go both ways with window.postMessage. `interactive` false lets taps fall through to a
 * parent Pressable (the small map in an order).
 */
const MapFrame = forwardRef<MapFrameHandle, Props>(function MapFrame({ html, style, interactive = true, accessibilityLabel, onMessage, acceptMessage }, ref) {
  const webView = useRef<WebView<{}>>(null);
  // Tiles from the gateway's proxy (services/mapTiles.ts); diagnostics only in development builds.
  const page = useMemo(() => finalizeMapPage(html, { apiBaseUrl: GATEWAY_BASE_URL, diagnostics: DEV }), [html]);
  const iframe = useRef<{ contentWindow: { postMessage: (data: string, origin: string) => void } | null } | null>(null);
  useImperativeHandle(ref, () => ({
    postMessage: (data: string) => {
      if (Platform.OS === "web") iframe.current?.contentWindow?.postMessage(data, "*");
      else webView.current?.postMessage(data);
    },
  }), []);

  // Web: listen to the iframe's messages (sandboxed page: origin "null", so the source window is what is checked).
  useEffect(() => {
    if (Platform.OS !== "web") return undefined;
    const target = globalThis as unknown as { addEventListener: (type: string, listener: (event: { source: unknown; data: unknown }) => void) => void; removeEventListener: (type: string, listener: (event: { source: unknown; data: unknown }) => void) => void };
    const listener = (event: { source: unknown; data: unknown }) => {
      const own = iframe.current?.contentWindow ?? null;
      if (own && event.source === own && handledTileMessage(event.data)) return;
      if (!onMessage) return;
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
          srcDoc: page,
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
        source={PAGE_BASE_URL ? { html: page, baseUrl: PAGE_BASE_URL } : { html: page }}
        // Not a browser User-Agent: a free ngrok tunnel then serves the tiles, not its HTML "browser warning" page.
        userAgent={MAP_WEBVIEW_USER_AGENT}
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
