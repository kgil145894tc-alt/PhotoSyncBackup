import { MobilePage } from '@/components/mobile-page';
import { PhotographerAssignmentSettings } from '@/components/photographer-assignment-settings';
import { useBottomNavHeight } from '@/hooks/use-bottom-nav-height';
import { useClientNavScroll } from '@/hooks/use-client-nav-scroll';

export default function PhotographerStaffScreen() {
  const navHeight = useBottomNavHeight('admin');
  const navScroll = useClientNavScroll();

  return (
    <MobilePage title="Staff" back={false} footerInset={navHeight} navScroll={navScroll}>
      <PhotographerAssignmentSettings />
    </MobilePage>
  );
}
