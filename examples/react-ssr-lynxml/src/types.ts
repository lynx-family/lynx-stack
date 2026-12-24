export interface FeedItem {
  id: string;
  title: string;
  tag: string;
  summary: string;
}

export interface PageInitData {
  headline: string;
  subtitle: string;
  initialCount?: number;
  deferBts?: boolean;
  items: FeedItem[];
}
