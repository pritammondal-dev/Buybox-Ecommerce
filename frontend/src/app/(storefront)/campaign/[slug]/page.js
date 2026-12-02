import React, { Suspense } from "react";
import { campaignService } from "../../../../services/campaign.service.js";
import { CampaignDetailView } from "./CampaignDetailView.jsx";
import { CampaignUnavailableState } from "../../../../components/storefront/common/CampaignUnavailableState.jsx";
import { classifyCampaignOrEventError } from "../../../../utils/campaign-state.util.js";
import { Skeleton } from "../../../../components/ui/Skeleton.jsx";

export async function generateMetadata({ params }) {
  const resolvedParams = await params;
  const slug = resolvedParams?.slug || "";

  if (slug) {
    try {
      const res = await campaignService.getCampaignBySlug(slug);
      const campaign = res?.data;
      if (campaign) {
        return {
          title: `${campaign.name} | Exclusive Deals | Buybox`,
          description:
            campaign.description ||
            `Limited time event: Discover verified discounts during ${campaign.name} on Buybox.`,
        };
      }
    } catch {
      // Fall through to non-indexed unavailable metadata
    }
  }

  return {
    title: "Campaign Unavailable | Buybox",
    description: "Explore active deals and promotions on Buybox.",
    robots: {
      index: false,
      follow: false,
    },
  };
}

function CampaignFallback() {
  return (
    <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8 py-8 space-y-6">
      <Skeleton className="h-44 w-full rounded-3xl" />
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
        {Array.from({ length: 8 }).map((_, i) => (
          <Skeleton key={i} className="aspect-square rounded-2xl" />
        ))}
      </div>
    </div>
  );
}

export default async function CampaignPage({ params, searchParams }) {
  const resolvedParams = await params;
  const resolvedSearchParams = await searchParams;
  const slug = resolvedParams?.slug || "";
  const isPreview = resolvedSearchParams?.preview === "true";

  if (!slug || !String(slug).trim()) {
    return <CampaignUnavailableState state="unavailable" entityLabel="Campaign" />;
  }

  let campaign = null;
  let errorState = null;
  try {
    const res = await campaignService.getCampaignBySlug(
      slug,
      isPreview ? { preview: "true" } : {}
    );
    campaign = res?.data;
  } catch (err) {
    errorState = classifyCampaignOrEventError(err).state;
  }

  if (errorState) {
    return <CampaignUnavailableState state={errorState} entityLabel="Campaign" />;
  }

  if (!campaign) {
    return <CampaignUnavailableState state="unavailable" entityLabel="Campaign" />;
  }

  return (
    <Suspense fallback={<CampaignFallback />}>
      <CampaignDetailView campaign={campaign} />
    </Suspense>
  );
}
