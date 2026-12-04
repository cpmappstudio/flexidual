import { Fragment, type ComponentProps, type ReactNode } from "react";
import { NextIntlClientProvider } from "next-intl";
import {
  ChatLoadEarlier,
  ChatMessageHistory,
} from "@/components/chat/chat-message-history";
import {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
  useMessageScrollerVisibility,
} from "@/components/ui/message-scroller";

export type ScrollMessage = { id: string; height: number; node?: ReactNode };

export function MessageScrollerThread({
  items,
  autoScroll = true,
  history,
}: {
  items: ScrollMessage[];
  autoScroll?: boolean;
  history?: ComponentProps<typeof ChatLoadEarlier>;
}) {
  return (
    <NextIntlClientProvider
      locale="en"
      timeZone="UTC"
      messages={{ classroom: { loadEarlierMessages: "Load earlier messages" } }}
    >
      <MessageScrollerProvider
        autoScroll={autoScroll}
        defaultScrollPosition="end"
      >
        <MessageScroller style={{ height: 400, width: 640, maxWidth: "100%" }}>
          <MessageScrollerViewport
            style={{
              height: "100%",
              overflowY: "auto",
              overscrollBehavior: "contain",
              contain: "content",
            }}
          >
            <ChatMessageHistory>
              <MessageScrollerItem messageId="notice">
                <div style={{ height: 24 }}>Chat notice</div>
              </MessageScrollerItem>
              {history && <ChatLoadEarlier {...history} />}
              {items.map((item, index) => (
                <Fragment key={item.id}>
                  {index === 0 && (
                    <MessageScrollerItem messageId={`day:${item.id}`}>
                      <div style={{ height: 24 }}>Day</div>
                    </MessageScrollerItem>
                  )}
                  <MessageScrollerItem messageId={item.id} data-chat-message>
                    {item.node ?? (
                      <div style={{ height: item.height }}>{item.id}</div>
                    )}
                  </MessageScrollerItem>
                </Fragment>
              ))}
            </ChatMessageHistory>
          </MessageScrollerViewport>
          <MessageScrollerButton aria-label="Latest messages" />
        </MessageScroller>
        <VisibleMessages />
      </MessageScrollerProvider>
    </NextIntlClientProvider>
  );
}

function VisibleMessages() {
  const { visibleMessageIds } = useMessageScrollerVisibility();
  return (
    <output aria-label="Visible messages">{visibleMessageIds.join(",")}</output>
  );
}
