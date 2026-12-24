import StudentProfile from "@/components/dashboards/student-home/student-profile-page";

export default async function StudentProfilePage({
  params,
}: {
  params: Promise<{ studentId: string }>;
}) {
  const { studentId } = await params;

  return <StudentProfile key={studentId} studentId={studentId} />;
}
