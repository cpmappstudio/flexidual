import {
  MessageScroller,
  MessageScrollerButton,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
} from "@/components/ui/message-scroller";

export type ScrollMessage = { id: string; height: number };

export function MessageScrollerThread({
  items,
  autoScroll = true,
}: {
  items: ScrollMessage[];
  autoScroll?: boolean;
}) {
  return (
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
          <MessageScrollerContent
            style={{
              display: "flex",
              flexDirection: "column",
              gap: 4,
              minHeight: "100%",
            }}
          >
            {items.map((item) => (
              <MessageScrollerItem
                key={item.id}
                messageId={item.id}
                style={{
                  flexShrink: 0,
                  contentVisibility: "auto",
                  containIntrinsicSize: "auto 160px",
                }}
              >
                <div style={{ height: item.height }}>{item.id}</div>
              </MessageScrollerItem>
            ))}
          </MessageScrollerContent>
        </MessageScrollerViewport>
        <MessageScrollerButton aria-label="Latest messages" />
      </MessageScroller>
    </MessageScrollerProvider>
  );
}
