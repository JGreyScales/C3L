using GradebookAPI.Data;
using GradebookAPI.DataTransferObjects;
using GradebookAPI.Models;
using GradebookAPI.Services.Interfaces;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.RazorPages;
using Microsoft.EntityFrameworkCore;

namespace GradebookAPI.Pages.Instructor
{
    public class InstructorModel : PageModel
    {
        private readonly ICourseService _courseService;
        private readonly GradebookDbContext _context;

        public List<CourseDto> Courses { get; private set; } = new();
        public List<Assessment> Assessments { get; private set; } = new();
        public string? ErrorMessage { get; private set; }

        [BindProperty(SupportsGet = true)]
        public string? CourseId { get; set; }

        public InstructorModel(
            ICourseService courseService,
            GradebookDbContext context)
        {
            _courseService = courseService;
            _context = context;
        }

        public async Task OnGetAsync()
        {
            try
            {
                var courses = await _courseService.GetCoursesAsync();

                Courses = courses
                    .Where(course => !course.Archived)
                    .ToList();
            }
            catch (HttpRequestException)
            {
                ErrorMessage = "Unable to retrieve courses.";
            }
            catch (System.Text.Json.JsonException)
            {
                ErrorMessage = "Unable to read course data.";
            }
            catch (InvalidOperationException)
            {
                ErrorMessage = "Course service is unavailable.";
            }
            catch (TaskCanceledException)
            {
                ErrorMessage = "The course service request timed out.";
            }

            if (ErrorMessage != null)
            {
                CourseId = null;
                return;
            }

            // No course has been selected.
            if (string.IsNullOrWhiteSpace(CourseId))
                return;

            // Verify that the selected course exists and is active.
            if (!Courses.Any(course => course.Id == CourseId))
            {
                ErrorMessage = "The selected course is unavailable.";
                CourseId = null;
                return;
            }

            // Retrieve assessments belonging to the selected course.
            Assessments = await _context.Assessments
                .AsNoTracking()
                .Where(a => a.CourseId == CourseId)
                .OrderBy(a => a.Title)
                .ToListAsync();
        }
    }
}