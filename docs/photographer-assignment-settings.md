# Photographer Assignment Settings

Apply [supabase-photographer-service-settings.sql](supabase-photographer-service-settings.sql) after the regular capacity and roster management migrations. Review it before applying it to Supabase. The migration leaves booking and assignment records in place.

Open **Staff → Studio Photographers**, ensure the studio owner and the owner’s brother each hold their corresponding position. The migration recognizes unique existing roster labels for Owner, Studio Owner, and Owner's Brother. When names differ or cannot be matched uniquely, designate the appropriate people in the roster. A roster record can hold only one position, and each studio position can have only one person.

In **Services**, open a regular service and select **Photographer Eligibility**. Select the eligible photographers, optionally pick a default, and save. An untouched service uses the active qualified roster and regular rotation. A service saved with an empty roster offers no new booking times. Inactive photographers can stay in a saved roster and take effect again on reactivation.

A booking request checks eligible capacity and remains pending for review. Confirmation rechecks the schedule and saves an assignment. If the default is unavailable, the app uses another eligible active photographer. If capacity was lost between submission and confirmation, the booking can be confirmed while awaiting assignment. Admins can review or switch to another eligible, available photographer in the existing booking details. Settings edits apply to future assignments.

Apply [supabase-event-team-additional-members.sql](supabase-event-team-additional-members.sql) after the single event team and roster management migrations. In **Staff → Event Team**, select **Add Member**, enter a name, and choose a role. Active additional members join future event assignments. The five required positions and saved booking snapshots are preserved.
